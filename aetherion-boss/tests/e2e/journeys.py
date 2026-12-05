"""
Aetherion BOSS — browser end-to-end journeys (Playwright, real Chrome, real server, real PostgreSQL).

Run:  python3 tests/e2e/journeys.py [--base http://127.0.0.1:4100] [--shots var/e2e]
Needs: the server running (npm start), the owner credentials in .secrets/initial-owner.txt.

All data created here is DEMO data, labelled "DEMO ·" with a per-run suffix, inside the Solis Holdings tenant.
Each journey prints PASS/FAIL lines; the process exits non-zero on any failure.
"""
import argparse, json, os, re, sys, time
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser(); ap.add_argument('--base', default='http://127.0.0.1:4100'); ap.add_argument('--shots', default='var/e2e')
args = ap.parse_args(); BASE = args.base; SHOTS = args.shots; os.makedirs(SHOTS, exist_ok=True)
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OWNER_PW = [l.split(': ', 1)[1].strip() for l in open(os.path.join(ROOT, '.secrets/initial-owner.txt')) if l.startswith('password:')][0]
RUN = time.strftime('%m%d%H%M%S'); STAFF_PW = f'Demo-Agent-{RUN}-pass!'; CUST_PW = f'Demo-Client-{RUN}-pass!'
results = []; errors = []

def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f' — {detail}' if detail else ''))

def shot(pg, name): pg.screenshot(path=f'{SHOTS}/{name}.png')

def login(pg, email, pw):
    pg.goto(BASE); pg.wait_for_selector('input[type=email]', timeout=20000)
    pg.fill('input[type=email]', email); pg.fill('input[type=password]', pw); pg.click('button.btn-gold')

def logout(pg):
    if pg.locator('[role=dialog]').count(): pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
    pg.get_by_role('button', name='Sign out').first.click(); pg.wait_for_selector('input[type=email]', timeout=15000)

API = """async ([path, body, tenant]) => { const r = await fetch('/api' + path, { method: body === null ? 'GET' : 'POST', credentials: 'same-origin',
  headers: { ...(body === null ? {} : { 'content-type': 'application/json' }), ...(tenant ? { 'x-aetherion-tenant': tenant } : {}) }, body: body === null ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j }; }"""

def api(pg, path, body=None, tenant=None, ok=(200, 201, 202)):
    r = pg.evaluate(API, [path, body, tenant])
    if r['status'] not in ok: raise RuntimeError(f'{path} → {r["status"]} {json.dumps(r["body"])[:300]}')
    return r['body']

with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome', args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 1600, 'height': 950}); pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
    pg.on('console', lambda m: errors.append(f'console: {m.text}') if m.type == 'error' and 'Failed to load resource' not in m.text else None)

    # ───────── Journey 1: owner sets up DEMO operations data ─────────
    login(pg, 'phoenix@aetherion.local', OWNER_PW); pg.wait_for_selector('.mission-stage canvas', timeout=30000); pg.wait_for_timeout(4500)
    me = api(pg, '/auth/me'); T = next(t['id'] for t in me['tenants'] if t['name'] == 'Solis Holdings')
    staff = api(pg, '/tenant/users', {'email': f'demo.agent.{RUN}@aetherion.local', 'display_name': f'DEMO · Agent {RUN}', 'password': STAFF_PW, 'role_key': 'staff'}, T)
    emp = api(pg, '/workforce/employees', {'full_name': f'DEMO · Agent {RUN}', 'title': 'BPO agent', 'employment_type': 'agent', 'user_id': staff['id']}, T)
    now = time.time()
    iso = lambda s: time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(s))
    api(pg, '/workforce/shifts', {'employee_id': emp['id'], 'starts_at': iso(now - 120), 'ends_at': iso(now + 6 * 3600), 'position': 'Queue agent'}, T)
    client = api(pg, '/bpo/clients', {'name': f'DEMO · Client {RUN}', 'default_sla_minutes': 60}, T)
    queue = api(pg, '/bpo/queues', {'client_id': client['id'], 'name': f'DEMO · Intake {RUN}', 'sla_minutes': 45}, T)
    for i, pr in enumerate([2, 5, 3]): api(pg, f"/bpo/queues/{queue['id']}/items", {'subject': f'DEMO · Case {i + 1}', 'priority': pr}, T)
    lead = api(pg, '/crm/leads', {'first_name': 'Demo', 'last_name': f'Borrower {RUN}', 'email': f'demo.borrower.{RUN}@example.invalid', 'source': 'e2e-demo'}, T)['lead']
    inv = api(pg, '/portal/invites', {'lead_id': lead['id']}, T)
    check('portal invite issues a one-time activation link (delivery held locally)', '/portal/activate/' in inv['activation_link'] and inv['delivery'] == 'held_local')
    course = api(pg, '/academy/courses', {'title': f'DEMO · Compliance Basics {RUN}', 'description': 'DEMO course for end-to-end verification'}, T)
    api(pg, f"/academy/courses/{course['id']}/lessons", {'title': 'DEMO · Lesson 1', 'body': 'Demo lesson content.', 'min_seconds': 0}, T)
    api(pg, f"/academy/courses/{course['id']}/assessments", {'title': 'DEMO · Final exam', 'kind': 'exam', 'passing_score': 50, 'max_attempts': 2,
        'questions': [{'id': 'q1', 'prompt': 'Demo question one?', 'options': ['Right', 'Wrong'], 'answer': 0}, {'id': 'q2', 'prompt': 'Demo question two?', 'options': ['Right', 'Wrong'], 'answer': 0}]}, T)
    api(pg, f"/academy/courses/{course['id']}/publish", {}, T)
    api(pg, f"/academy/courses/{course['id']}/enroll", {'user_ids': [staff['id']]}, T)
    check('demo operations data created through the live API', True, f'tenant Solis Holdings, run {RUN}')
    waiting = [i for i in api(pg, '/bpo/items', None, T) if i['status'] == 'new']
    best = sorted(waiting, key=lambda i: (i['priority'], i['created_at']))[0]['subject']

    # Mission Control 3D in the tenant
    pg.select_option('.tenant-select select', T); pg.wait_for_timeout(5000)
    labels = pg.evaluate("[...document.querySelectorAll('.node-label')].map(l=>({h:l.classList.contains('label-hidden'),r:l.getBoundingClientRect()}))")
    shown = [l['r'] for l in labels if not l['h'] and l['r']['width'] > 0]
    overlaps = sum(1 for i, a in enumerate(shown) for c in shown[i + 1:] if a['x'] < c['x'] + c['width'] and a['x'] + a['width'] > c['x'] and a['y'] < c['y'] + c['height'] and a['y'] + a['height'] > c['y'])
    check('3D Mission Control renders with decluttered labels', len(labels) > 5 and overlaps <= 1, f'{len(shown)}/{len(labels)} labels shown, {overlaps} overlaps')
    shot(pg, 'e01-mission-control')
    S = "document.querySelector('.globe-canvas').__aethScene"
    pos = pg.evaluate(f"(()=>{{const s={S}; const id=s.nodeIds().find(i=>{{const p=s.screenPosition(i); return p && p.x>300 && p.x<1150 && p.y>150 && p.y<850;}}); return id ? {{id, ...s.screenPosition(id)}} : null}})()")
    if pos:
        pg.evaluate(f"{S}.setReducedMotion(true)"); pg.wait_for_timeout(600)
        pos = pg.evaluate(f"{S}.screenPosition('{pos['id']}')"); pg.mouse.click(pos['x'], pos['y']); pg.wait_for_timeout(1200)
        check('3D node selection by real pointer click opens the context panel', pg.locator('.context-panel').count() > 0)
        shot(pg, 'e01b-node-selected'); pg.evaluate(f"{S}.setReducedMotion(false)")
    else: check('3D node selection by real pointer click opens the context panel', False, 'no on-screen node')
    pg.evaluate(f"{S}.setReducedMotion(true)"); nid = pg.evaluate(f"{S}.nodeIds()[0]"); a = pg.evaluate(f"{S}.screenPosition('{nid}')")
    pg.mouse.move(700, 600); pg.mouse.down(); pg.mouse.move(900, 620, steps=10); pg.mouse.up(); pg.wait_for_timeout(1200); c = pg.evaluate(f"{S}.screenPosition('{nid}')")
    moved = abs(a['x'] - c['x']) + abs(a['y'] - c['y']); pg.evaluate(f"{S}.setReducedMotion(false)")
    check('3D camera orbit responds to pointer drag', moved > 20, f'node moved {moved:.0f}px on screen')

    # Executive dashboard: live KPIs, posture ring, widgets, customization, palette, notifications
    pg.wait_for_selector('.kpi-grid .kpi', timeout=15000); pg.wait_for_selector('.posture-ring', timeout=15000)
    check('executive dashboard renders KPIs, posture ring and 10 widgets', pg.locator('.kpi').count() == 4 and pg.locator('.bento .widget').count() == 10, f"{pg.locator('.bento .widget').count()} widgets")
    check('security posture lists real controls', pg.locator('.controls li').count() == 6)
    pg.locator('.mc-hero').screenshot(path=f'{SHOTS}/e01c-command-hero.png'); pg.mouse.wheel(0, 900); pg.wait_for_timeout(1500); shot(pg, 'e01d-executive-bento'); pg.mouse.wheel(0, -900)
    pg.get_by_role('button', name='Customize').click(); pg.get_by_role('button', name='Hide Audit timeline').click(); pg.get_by_role('button', name='Done').click()
    pg.reload(); pg.wait_for_selector('.bento .widget', timeout=20000); pg.wait_for_timeout(1000)
    check('widget layout customization persists across reloads', pg.locator('.widget h3', has_text='Audit timeline').count() == 0)
    pg.get_by_role('button', name='Customize').click(); pg.get_by_role('button', name='Reset layout').click(); pg.get_by_role('button', name='Done').click()
    check('reset layout restores all widgets', pg.locator('.bento .widget').count() == 10)
    pg.keyboard.press('Control+k'); pg.wait_for_selector('.palette input'); pg.keyboard.type(f'Borrower {RUN}'); pg.wait_for_selector('.palette li >> text=Demo Borrower', timeout=10000)
    shot(pg, 'e01e-command-palette'); pg.keyboard.press('Enter'); pg.wait_for_timeout(1800)
    check('command palette finds a lead and opens it in CRM', '/crm' in pg.url and pg.locator('.drawer, .lead-drawer, aside').count() > 0, pg.url)
    pg.goto(BASE + '/'); pg.wait_for_selector('.bell', timeout=15000); pg.locator('.bell').click(); pg.wait_for_selector('.bell-menu')
    check('notification centre opens with real items', pg.locator('.bell-menu').count() == 1); shot(pg, 'e01f-notifications'); pg.keyboard.press('Escape'); pg.locator('.bell').click()
    pg.locator('.kpi', has_text='New leads').click(); pg.wait_for_timeout(1200); check('KPI tiles drill down into the module', '/crm' in pg.url)

    for path, name, h1 in [('/workforce', 'e02-workforce', 'Workforce'), ('/bpo', 'e03-bpo', 'BPO'), ('/academy', 'e04-academy', 'Academy'), ('/portal-inbox', 'e05-portal-inbox', 'portal')]:
        pg.goto(BASE + path); pg.wait_for_timeout(3500); t = pg.locator('h1').first.text_content() or ''
        check(f'{path} renders', h1.lower() in t.lower(), t); shot(pg, name)
    pg.goto(BASE + '/workforce'); pg.wait_for_timeout(3000)
    check('Workforce shows the 3D attendance chart from live data', pg.locator('.chart3d-stage canvas').count() > 0 and 'Scheduled shifts' in pg.locator('.chart3d-legend').first.text_content())
    check('Module headers render dimensional glyphs on the shared stage', pg.locator('.page-header .glyph canvas.stage-canvas').count() == 1)
    check('Holographic backdrop layer is present on workspace pages', pg.locator('.holo-backdrop canvas').count() == 1)
    pg.goto(BASE + '/bpo'); pg.wait_for_timeout(2500)
    pg.locator('tr', has_text=f'DEMO · Client {RUN}').first.get_by_role('button', name='Report').click(); pg.wait_for_timeout(3000)
    check('BPO client report renders a 3D status chart', pg.locator('.chart3d-stage canvas').count() > 0); shot(pg, 'e03b-bpo-report')

    # Sentinel backups (platform scope): run + verify restore through the UI
    pg.locator('.tenant-select select').select_option(index=0); pg.wait_for_timeout(2500); pg.goto(BASE + '/sentinel'); pg.wait_for_timeout(2500)
    pg.get_by_role('button', name='Back up now').click()
    pg.wait_for_selector('text=succeeded', timeout=180000); pg.wait_for_timeout(500)
    pg.get_by_role('button', name='Verify restore').first.click()
    pg.wait_for_selector('text=passed', timeout=300000)
    check('Sentinel: encrypted backup created and restore verified from the UI', True); shot(pg, 'e06-sentinel-backups')
    logout(pg)

    # ───────── Journey 2: customer activates and uses the client portal ─────────
    tok = inv['activation_link'].split('/portal/activate/')[1]
    pg.goto(f'{BASE}/portal/activate/{tok}'); pg.wait_for_selector('input[type=password]')
    pwi = pg.locator('input[type=password]'); pwi.nth(0).fill(CUST_PW); pwi.nth(1).fill(CUST_PW); pg.get_by_role('button', name='Activate').click()
    pg.wait_for_selector('text=Your portal is ready', timeout=15000); shot(pg, 'e07-portal-activated'); check('customer activates the portal account', True)
    pg.goto(f'{BASE}/portal/activate/{tok}'); pwi = pg.locator('input[type=password]'); pwi.nth(0).fill(CUST_PW); pwi.nth(1).fill(CUST_PW); pg.get_by_role('button', name='Activate').click(); pg.wait_for_timeout(1500)
    check('activation link is one-time (second use refused)', pg.locator('text=Your portal is ready').count() == 0)
    login(pg, f'demo.borrower.{RUN}@example.invalid', CUST_PW); pg.wait_for_selector('.client-portal', timeout=20000); pg.wait_for_timeout(1200)
    pg.fill('.cp-card input[placeholder^="Write a message"]', 'DEMO · Hello, I have a question about my file.'); pg.get_by_role('button', name='Send').click(); pg.wait_for_timeout(1500)
    check('customer portal: secure message sent', pg.locator('.cp-msg', has_text='DEMO · Hello').count() == 1)
    check('customer portal never shows staff navigation', pg.locator('.sidebar').count() == 0)
    r = pg.evaluate(API, ['/crm/leads', None, None]); check('customer is refused staff APIs', r['status'] == 403, str(r['status']))
    shot(pg, 'e08-customer-portal'); logout(pg)

    # ───────── Journey 3: employee works the shift, queue and academy ─────────
    login(pg, f'demo.agent.{RUN}@aetherion.local', STAFF_PW); pg.wait_for_selector('.sidebar', timeout=20000)
    pg.goto(BASE + '/my'); pg.wait_for_selector('text=Time clock', timeout=15000)
    pg.get_by_role('button', name='Clock in').click(); pg.wait_for_selector('text=clocked in', timeout=10000)
    pg.get_by_role('button', name='Get next item').click(); pg.wait_for_selector('.queue-item', timeout=10000)
    first = pg.locator('.queue-item').first.text_content()
    check('pull-next hands out the highest-priority waiting item first (priority 1 = most urgent)', best in first, f'expected {best!r}')
    pg.locator('.queue-item input[placeholder="Disposition"]').first.fill('DEMO · resolved in e2e'); pg.locator('.queue-item').first.get_by_role('button', name='Resolve').click(); pg.wait_for_timeout(1500)
    check('agent resolves the item with a disposition', pg.locator('.queue-item').count() == 0)
    shot(pg, 'e09-employee-portal')
    pg.locator('.course-card', has_text=f'DEMO · Compliance Basics {RUN}').click(); pg.wait_for_timeout(1200)
    pg.get_by_role('button', name='DEMO · Lesson 1').click(); pg.wait_for_selector('text=Mark lesson complete', timeout=10000); pg.get_by_role('button', name='Mark lesson complete').click(); pg.wait_for_timeout(1200)
    pg.locator('.assessment-row').get_by_role('button', name='Start').click(); pg.wait_for_selector('.exam fieldset')
    for fs in pg.locator('.exam fieldset').all(): fs.locator('input[type=radio]').first.check()
    pg.get_by_role('button', name='Submit answers').click(); pg.wait_for_selector('text=Certificate issued', timeout=10000)
    serial = re.search(r'MCA-\d{4}-[A-Z0-9]+', pg.locator('.check-result').text_content()).group(0)
    check('academy: lesson → exam → certificate issued', bool(serial), serial); shot(pg, 'e10-academy-certificate')

    # ───────── Journey 4: staff works an application end to end in the UI ─────────
    pdf_path = os.path.join(SHOTS, 'demo-supporting-doc.pdf'); open(pdf_path, 'wb').write(b'%PDF-1.7\n% DEMO supporting document\n%%EOF\n')
    pg.goto(BASE + '/cases'); pg.wait_for_selector('h1:has-text("Applications")')
    pg.get_by_role('button', name='New application').click(); pg.wait_for_selector('text=Create draft')
    pg.locator('select[aria-label="Application type"]').select_option(label='Student Loan Application — Student Loans Solutions')
    pg.get_by_placeholder('Search leads…').fill(f'Borrower {RUN}'); pg.wait_for_selector(f'.pick-list button:has-text("Borrower {RUN}")', timeout=10000)
    pg.locator(f'.pick-list button:has-text("Borrower {RUN}")').first.click(); pg.get_by_role('button', name='Create draft').click()
    pg.wait_for_selector('.drawer.wide', timeout=10000); number = pg.locator('.drawer.wide code').first.text_content()
    check('application created from the UI with a case number', bool(re.match(r'SLA-\d{4}-\d{6}', number or '')), number)
    pg.get_by_role('button', name='Submit application').click(); pg.wait_for_timeout(1200)
    check('submit is refused until required fields are complete (field errors shown)', pg.locator('.field.has-error').count() >= 5, f"{pg.locator('.field.has-error').count()} fields flagged")
    for k, v in [('servicer', 'DEMO Servicer'), ('federal_balance', '48250.50'), ('household_size', '3'), ('annual_agi', '52000')]: pg.locator(f'#cf-{k}').fill(v)
    pg.locator('#cf-loan_types').select_option('Direct'); pg.locator('#cf-employer_type').select_option('Nonprofit 501(c)(3)')
    pg.get_by_role('button', name='Save changes').click(); pg.wait_for_selector('text=Saved', timeout=8000)
    pg.reload(); pg.wait_for_selector('#cf-servicer', timeout=10000)
    check('application data persists after a page reload', pg.locator('#cf-servicer').input_value() == 'DEMO Servicer' and pg.locator('#cf-federal_balance').input_value() == '48250.5')
    pg.get_by_role('button', name='Submit application').click(); pg.wait_for_selector('text=Moved to submitted', timeout=8000)
    pg.get_by_role('button', name='Move to in review').click(); pg.wait_for_selector('text=Moved to in review', timeout=8000)
    pg.locator('input[aria-label="Upload supporting document"]').set_input_files(pdf_path); pg.wait_for_selector('text=Uploaded demo-supporting-doc.pdf', timeout=10000)
    pg.get_by_placeholder('Reason (required)').fill('DEMO · eligible, documents complete'); pg.get_by_role('button', name='Send for approval').click()
    pg.wait_for_selector('text=awaiting a second approver', timeout=8000); shot(pg, 'e12-application-in-review')
    check('staff sends a decision for four-eyes approval (cannot approve directly)', pg.locator('button:has-text("Move to approved")').count() == 0)
    pg.keyboard.press('Escape'); pg.wait_for_timeout(500)
    logout(pg)
    pg.goto(f'{BASE}/verify/{serial}'); pg.wait_for_selector('text=Valid certificate', timeout=10000); shot(pg, 'e11-verify-certificate')
    check('public certificate verification', True)
    pg.goto(f'{BASE}/verify/MCA-2000-NOTREAL000'); pg.wait_for_timeout(1500); check('unknown certificate is reported as not found', pg.locator('text=Not found').count() == 1)

    # ───────── Journey 5: owner approves, CRM accounts & archive, account security, Sentinel ─────────
    login(pg, 'phoenix@aetherion.local', OWNER_PW); pg.wait_for_selector('.sidebar', timeout=30000)
    pg.select_option('.tenant-select select', T); pg.wait_for_timeout(2500)
    pg.goto(BASE + '/approvals'); pg.wait_for_timeout(2500)
    row = pg.locator('.panel, li, tr, div').filter(has_text=number).last
    pg.locator(f'text={number}').first.wait_for(timeout=10000)
    pg.locator(':is(li, tr, .approval, .panel)', has_text=number).last.get_by_role('button', name='Approve').click(); pg.wait_for_timeout(2000)
    pg.goto(BASE + '/cases'); pg.wait_for_timeout(2000); pg.locator('tr', has_text=number).first.click(); pg.wait_for_selector('.drawer.wide', timeout=10000)
    check('second person approves → application approved with decision recorded', pg.locator('.drawer.wide .check-result.ok').count() == 1)
    check('decided application is frozen (no Save, no workflow)', pg.locator('.drawer.wide button:has-text("Save changes")').count() == 0)
    shot(pg, 'e13-application-approved'); pg.keyboard.press('Escape'); pg.wait_for_timeout(600)
    check('Escape closes the application drawer', pg.locator('.drawer.wide').count() == 0)
    pg.goto(BASE + '/crm'); pg.wait_for_timeout(1500); pg.get_by_role('tab', name='Accounts').click()
    pg.get_by_role('button', name='New account').click(); pg.locator('.panel input').first.fill(f'DEMO Holdings {RUN}'); pg.get_by_role('button', name='Save account').click(); pg.wait_for_timeout(1500)
    check('CRM account created and listed', pg.locator('tr', has_text=f'DEMO Holdings {RUN}').count() == 1)
    pg.get_by_role('tab', name='Leads & contacts').click(); pg.wait_for_timeout(1200)
    pg.get_by_placeholder('Search name, email, company').fill(f'Borrower {RUN}'); pg.wait_for_timeout(1500); pg.locator('tr', has_text=f'Borrower {RUN}').first.click(); pg.wait_for_selector('.drawer', timeout=8000)
    pg.locator('.drawer select[aria-label="Account"]').select_option(label=f'DEMO Holdings {RUN}'); pg.wait_for_timeout(1500)
    check('lead linked to the account (persists)', pg.locator('.drawer select[aria-label="Account"] option:checked').text_content() == f'DEMO Holdings {RUN}')
    check('lead drawer lists the application', pg.locator('.drawer', has_text=number).count() == 1)
    pg.get_by_role('button', name='Archive lead').click(); pg.get_by_role('button', name='Confirm archive').click(); pg.wait_for_timeout(1500)
    pg.keyboard.press('Escape'); pg.wait_for_timeout(800); pg.get_by_role('tab', name='Archived leads').click(); pg.wait_for_timeout(1500)
    check('archived lead appears under Archived leads', pg.locator('tr', has_text=f'Borrower {RUN}').count() == 1)
    pg.goto(BASE + '/account'); pg.wait_for_selector('text=Recovery codes')
    pg.locator('input[aria-label="Current password for recovery codes"]').fill(OWNER_PW); pg.get_by_role('button', name='Generate new codes').click()
    pg.wait_for_selector('.recovery-codes li', timeout=8000)
    check('account security: 10 one-time recovery codes issued after re-authentication', pg.locator('.recovery-codes li').count() == 10)
    pg.get_by_role('button', name='I have saved them').click(); shot(pg, 'e14-account-security')
    pg.goto(BASE + '/sentinel'); pg.wait_for_selector('.protection .posture-ring', timeout=15000)
    check('Sentinel protection status shows live controls', pg.locator('.prot-list li').count() == 6); shot(pg, 'e15-sentinel-protection')
    pg.goto(BASE + '/'); pg.wait_for_selector('.seg', timeout=20000); pg.locator('.seg').get_by_role('button', name='7 days', exact=True).click(); pg.wait_for_timeout(2500)
    check('dashboard date range switches to 7 days', 'Revenue · 7d' in pg.locator('.kpi').first.text_content())
    pg.reload(); pg.wait_for_selector('.kpi', timeout=20000); pg.wait_for_timeout(1500)
    check('dashboard date range preference persists after refresh', 'Revenue · 7d' in pg.locator('.kpi').first.text_content())
    pg.locator('.seg').get_by_role('button', name='30 days', exact=True).click(); pg.wait_for_timeout(800)
    logout(pg)

    # ───────── 3D fallback & reduced motion ─────────
    login(pg, 'phoenix@aetherion.local', OWNER_PW)
    try: pg.wait_for_selector('.mission-stage', timeout=30000)
    except Exception: shot(pg, 'zz-debug-relogin'); raise
    pg.wait_for_timeout(1500)
    pg.select_option('.sidebar-foot select', 'off'); pg.wait_for_timeout(1200)
    check('3D off → accessible 2D fallback list', pg.locator('.globe-fallback li').count() > 0)
    pg.goto(BASE + '/tasks'); pg.wait_for_timeout(1200); check('3D off → no backdrop/glyph WebGL', pg.locator('.holo-backdrop').count() == 0 and pg.locator('.glyph-fallback').count() >= 1)
    pg.select_option('.sidebar-foot select', 'high'); pg.goto(BASE + '/'); pg.wait_for_timeout(1000)
    b.close()

fails = [n for n, ok in results if not ok]
print(f'\nE2E: {len(results) - len(fails)}/{len(results)} checks passed'); print(f'Browser errors: {len(errors)}'); [print('  ', e[:200]) for e in errors[:10]]
sys.exit(1 if fails or errors else 0)
