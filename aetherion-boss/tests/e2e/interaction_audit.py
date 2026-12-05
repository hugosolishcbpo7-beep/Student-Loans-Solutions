"""
Aetherion BOSS — automated interaction audit (real Chrome, real server, ISOLATED database).

Run against a server whose database is a restored copy (clicking every control mutates data):
    python3 tests/e2e/interaction_audit.py --base http://127.0.0.1:4101 --out var/audit

For every role × every page reachable from that role's navigation:
  * console errors, uncaught page errors, failed HTTP responses (>= 400, except expected 401 probes)
  * axe-core accessibility violations (critical / serious)
  * horizontal overflow at desktop, tablet and mobile widths
  * every visible, enabled button / tab / select is exercised; a control with NO observable effect within 1.5 s
    (no navigation, no network request, no DOM change, no dialog) is reported as DEAD
  * disabled controls are counted and checked for an explanation (title or nearby hint)
Writes var/audit/interaction-audit.json and a console summary; exits non-zero on dead controls or errors.
"""
import argparse, json, os, re, sys, time
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser(); ap.add_argument('--base', default='http://127.0.0.1:4101'); ap.add_argument('--out', default='var/audit'); ap.add_argument('--max-per-page', type=int, default=60); ap.add_argument('--roles', default=''); ap.add_argument('--routes', default='')
args = ap.parse_args(); BASE = args.base; os.makedirs(args.out, exist_ok=True)
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OWNER_PW = [l.split(': ', 1)[1].strip() for l in open(os.path.join(ROOT, '.secrets/initial-owner.txt')) if l.startswith('password:')][0]
AXE = open(os.path.join(ROOT, 'node_modules/axe-core/axe.min.js')).read()
RUN = time.strftime('%H%M%S'); PW = f'Audit-Role-{RUN}-Pass!'
# Never clicked: ends the session, touches shared key material, or long-running platform jobs (covered by their own tests).
SKIP = re.compile(r'^(sign out|rotate|back up now|verify restore|copy|restart 3d view|×|close)$|rotate key', re.I)
VIEWPORTS = {'desktop': (1600, 950), 'tablet': (834, 1112), 'mobile': (390, 844)}
OBSERVER = """() => { if (window.__aa) return; window.__aa = { m: 0 }; new MutationObserver((l) => { window.__aa.m += l.length; }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); }"""

API = """async ([path, body, tenant, method]) => { const r = await fetch('/api' + path, { method: method || (body === null ? 'GET' : 'POST'), credentials: 'same-origin',
  headers: { ...(body === null ? {} : { 'content-type': 'application/json' }), ...(tenant ? { 'x-aetherion-tenant': tenant } : {}) }, body: body === null ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j }; }"""

report = {'base': BASE, 'started': time.strftime('%Y-%m-%d %H:%M:%S'), 'roles': {}}

def login(pg, email, pw):
    pg.goto(BASE); pg.wait_for_selector('input[type=email]', timeout=20000)
    pg.fill('input[type=email]', email); pg.fill('input[type=password]', pw); pg.click('button.btn-gold'); pg.wait_for_timeout(3500)

def setup_users(pg):
    login(pg, 'phoenix@aetherion.local', OWNER_PW)
    me = pg.evaluate(API, ['/auth/me', None, None, None])['body']; T = next(t['id'] for t in me['tenants'] if t['name'] == 'Solis Holdings')
    users = {}
    for role in ['tenant_admin', 'manager', 'staff', 'auditor', 'student']:
        email = f'audit.{role}.{RUN}@aetherion.local'
        r = pg.evaluate(API, ['/tenant/users', {'email': email, 'display_name': f'AUDIT · {role}', 'password': PW, 'role_key': role}, T, None])
        assert r['status'] == 201, r; users[role] = email
    lead = pg.evaluate(API, ['/crm/leads', {'first_name': 'AUDIT', 'last_name': f'Customer {RUN}', 'email': f'audit.customer.{RUN}@example.invalid'}, T, None])['body']['lead']
    inv = pg.evaluate(API, ['/portal/invites', {'lead_id': lead['id']}, T, None])['body']
    tok = inv['activation_link'].split('/portal/activate/')[1]
    pg.evaluate(API, [f'/portal-activate/{tok}', {'password': PW}, None, None]); users['customer'] = f'audit.customer.{RUN}@example.invalid'
    pg.evaluate("""() => fetch('/api/auth/logout', { method: 'POST' })""")
    return T, users

def audit_page(pg, role, route, events, vp_name):
    res = {'route': route, 'viewport': vp_name, 'console_errors': [], 'failed_requests': [], 'controls': 0, 'clicked': 0, 'dead': [], 'disabled': 0, 'disabled_unexplained': [], 'a11y': [], 'overflow_px': 0}
    events.clear(); pg.goto(BASE + route); pg.wait_for_timeout(2600)
    res['console_errors'] = [e for e in events if e[0] in ('console', 'pageerror')]
    res['failed_requests'] = [e for e in events if e[0] == 'response']
    res['overflow_px'] = pg.evaluate("Math.max(0, document.documentElement.scrollWidth - window.innerWidth)")
    if vp_name != 'desktop': return res
    try:
        pg.evaluate(AXE); v = pg.evaluate("""async () => (await axe.run(document, { resultTypes: ['violations'], runOnly: ['wcag2a', 'wcag2aa'] })).violations.filter(v => ['critical','serious'].includes(v.impact)).map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help, sample: v.nodes[0]?.target?.join(' ') }))""")
        res['a11y'] = v
    except Exception as e: res['a11y'] = [{'id': 'axe-error', 'impact': 'n/a', 'help': str(e)[:120]}]
    sel = "main.content button:visible, main.content [role=tab]:visible, main.content select:visible, .client-portal button:visible, .client-portal select:visible"
    labels = pg.evaluate(f"""() => [...document.querySelectorAll('main.content button, main.content [role=tab], main.content select, .client-portal button, .client-portal select')].filter(e => e.offsetParent !== null).map((e, i) => ({{ i, tag: e.tagName, text: (e.innerText || e.getAttribute('aria-label') || e.title || '').trim().slice(0, 60), disabled: e.disabled, title: e.title || '', selected: e.getAttribute('aria-selected') === 'true' || e.getAttribute('aria-pressed') === 'true' }}))""")
    res['controls'] = len(labels); seen = set()
    for c in labels:
        if c['disabled']:
            res['disabled'] += 1
            if not c['title'] and c['tag'] == 'BUTTON': res['disabled_unexplained'].append(c['text'])
            continue
        if c.get('selected'): continue                     # clicking the already-selected tab/toggle correctly does nothing
        key = (c['tag'], c['text'])
        if key in seen or SKIP.search(c['text'] or ''): continue
        seen.add(key)
        if res['clicked'] >= args.max_per_page: break
        if pg.url.rstrip('/') != (BASE + route).rstrip('/') and route != '/': pg.goto(BASE + route); pg.wait_for_timeout(1800)
        pg.evaluate(OBSERVER); pg.evaluate("() => { window.__aa.m = 0; }")
        before_url = pg.url; reqs = []; dialogs = []
        on_req = lambda r: reqs.append(r.url) if '/api/events' not in r.url else None
        pg.on('request', on_req); pg.once('dialog', lambda d: (dialogs.append(d.message), d.dismiss()))
        try:
            loc = pg.locator(sel).filter(has_text=c['text']).first if c['text'] and c['tag'] != 'SELECT' else None
            if c['tag'] == 'SELECT':
                s = pg.locator('main.content select:visible, .client-portal select:visible').nth(min(c['i'], pg.locator('main.content select:visible, .client-portal select:visible').count() - 1))
                opts = s.evaluate("e => [...e.options].map(o => o.value)")
                cur = s.evaluate("e => e.value"); nxt = next((o for o in opts if o != cur), None)
                if nxt is None: pg.remove_listener('request', on_req); continue
                s.select_option(nxt)
            elif loc is not None and loc.count():
                loc.click(timeout=3000)
            else:
                pg.remove_listener('request', on_req); continue
            pg.wait_for_timeout(1500)
        except Exception as e:
            res['dead'].append({'control': c['text'], 'tag': c['tag'], 'error': str(e).split('\n')[0][:160]}); pg.remove_listener('request', on_req); continue
        pg.remove_listener('request', on_req)
        mutations = pg.evaluate("() => window.__aa ? window.__aa.m : 0")
        res['clicked'] += 1
        if not (reqs or dialogs or mutations or pg.url != before_url):
            res['dead'].append({'control': c['text'], 'tag': c['tag']})
        if pg.locator('main [role=dialog], .client-portal [role=dialog]').count():
            pg.keyboard.press('Escape'); pg.wait_for_timeout(500)
            if pg.locator('main [role=dialog], .client-portal [role=dialog]').count(): res.setdefault('escape_does_not_close', []).append(c['text'])
        if pg.url != before_url or pg.locator('[role=dialog], .palette-backdrop').count():
            pg.keyboard.press('Escape'); pg.goto(BASE + route); pg.wait_for_timeout(1500)
    # errors raised by the clicks themselves
    res['console_errors'] = [e for e in events if e[0] in ('console', 'pageerror')]
    res['failed_requests'] = [e for e in events if e[0] == 'response']
    return res

with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome', args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 1600, 'height': 950}); pg = ctx.new_page()
    T, users = setup_users(pg); ctx.close()
    accounts = [('platform_owner', 'phoenix@aetherion.local', OWNER_PW)] + [(r, e, PW) for r, e in users.items()]
    only = set(filter(None, args.roles.split(',')))
    for role, email, pw in accounts:
        if only and role not in only: continue
        rctx = b.new_context(viewport={'width': 1600, 'height': 950}); pg = rctx.new_page(); events = []
        pg.on('console', lambda m: events.append(('console', m.text[:200])) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        pg.on('pageerror', lambda e: events.append(('pageerror', str(e)[:200])))
        pg.on('response', lambda r: events.append(('response', r.status, r.request.method, r.url.replace(BASE, '')[:120])) if r.status >= 400 and not (r.status == 401 and '/auth/me' in r.url) else None)
        login(pg, email, pw)
        if role == 'platform_owner': pg.select_option('.tenant-select select', T); pg.wait_for_timeout(2500)
        routes = pg.evaluate("[...new Set([...document.querySelectorAll('.sidebar a.nav-item')].map(a => new URL(a.href).pathname))]") or ['/']
        if pg.locator('.sidebar').count(): routes.append('/account')
        if args.routes: routes = [r for r in routes if r in args.routes.split(',')]
        print(f'== {role}: {len(routes)} pages'); role_res = []
        for r in routes:
            res = audit_page(pg, role, r, events, 'desktop'); role_res.append(res)
            print(f"  {r:16} controls {res['controls']:3} clicked {res['clicked']:3} dead {len(res['dead'])} disabled {res['disabled']} console {len(res['console_errors'])} http {len(res['failed_requests'])} a11y {len(res['a11y'])}")
        for vp in ('tablet', 'mobile'):
            pg.set_viewport_size({'width': VIEWPORTS[vp][0], 'height': VIEWPORTS[vp][1]})
            for r in routes:
                res = audit_page(pg, role, r, events, vp); role_res.append(res)
            pg.set_viewport_size({'width': VIEWPORTS['desktop'][0], 'height': VIEWPORTS['desktop'][1]})
        report['roles'][role] = role_res; rctx.close()
    b.close()

def total(k, f=len): return sum(f(x[k]) for rr in report['roles'].values() for x in rr)
summary = {'pages': sum(1 for rr in report['roles'].values() for x in rr if x['viewport'] == 'desktop'), 'controls': total('controls', int), 'clicked': total('clicked', int), 'dead': total('dead'),
           'console_errors': total('console_errors'), 'failed_requests': total('failed_requests'), 'a11y_serious': total('a11y'),
           'escape_does_not_close': sum(len(x.get('escape_does_not_close', [])) for rr in report['roles'].values() for x in rr), 'overflow_pages': sum(1 for rr in report['roles'].values() for x in rr if x['overflow_px'] > 2), 'disabled_unexplained': total('disabled_unexplained')}
report['summary'] = summary
json.dump(report, open(os.path.join(args.out, f"interaction-audit{'-' + '-'.join(sorted(only)) if only else ''}.json"), 'w'), indent=1)
print('\nSUMMARY', json.dumps(summary))
sys.exit(1 if summary['dead'] or summary['console_errors'] or summary['failed_requests'] else 0)
