import { type FormEvent, useCallback, useState } from 'react';

/** Name of the hidden field bots fill in and people never see. */
export const HONEYPOT_FIELD = 'company_website';

export type FormSubmissionStatus = 'idle' | 'submitting' | 'success' | 'error';

export type FormValues = Record<string, FormDataEntryValue | FormDataEntryValue[]>;

type FieldErrors = Record<string, string>;

type FormSubmissionOptions = {
	/**
	 * Where the values go. Throw to report failure: an error carrying `fields`
	 * ({ name: message }) fills `fieldErrors` per field; anything else sets `isError` alone.
	 */
	submit: (values: FormValues, formData: FormData) => Promise<unknown>;
	/** Clear the inputs after a successful send. */
	resetOnSuccess?: boolean;
};

const toValues = (formData: FormData): FormValues => {
	const values: FormValues = {};

	for (const key of new Set(formData.keys())) {
		const entries = formData.getAll(key);

		values[key] = entries.length > 1 ? entries : entries[0];
	}

	return values;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** A submit function may attach `fields: { [name]: message }` to the error it throws to report per-field problems. */
const fieldErrorsFrom = (error: unknown): FieldErrors => {
	const fields = isRecord(error) ? error.fields : null;
	if (!isRecord(fields)) return {};
	return Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
};

/** 0 when the request never reached a server (offline, blocked). */
const statusFrom = (error: unknown): number => (isRecord(error) && typeof error.status === 'number' ? error.status : 0);

const HONEYPOT_STYLE = {
	position: 'absolute',
	left: '-10000px',
	width: '1px',
	height: '1px',
	overflow: 'hidden',
} as const;

/**
 * Submit logic for any form — contact, quote, booking request, newsletter,
 * RSVP. It owns sending, status and errors; the site owns every field, label,
 * message and the layout.
 *
 *   // post to the site's own API route (first-party; see routes/api.inquiries.ts)
 *   const form = useFormSubmission({ submit: (_values, data) => fetch('/api/inquiries', { method: 'POST', body: data }) });
 *
 *   <form onSubmit={form.onSubmit}>
 *     <input {...form.honeypotProps} />
 *     <input name="email" type="email" required aria-invalid={Boolean(form.fieldErrors.email)} />
 *     {form.fieldErrors.email && <p>{form.fieldErrors.email}</p>}
 *     <button disabled={form.isSubmitting}>…</button>
 *     {form.isSuccess && <p>…thank-you copy in the site's language…</p>}
 *   </form>
 *
 * A filled honeypot ends silently in `success` without sending anything.
 * `errorStatus` (429 rate limited, 0 offline, …) lets the error copy say what to
 * do next; write that copy yourself, in the site's language.
 */
export function useFormSubmission({ submit, resetOnSuccess = true }: FormSubmissionOptions) {
	const [status, setStatus] = useState<FormSubmissionStatus>('idle');
	const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
	const [errorStatus, setErrorStatus] = useState<number | null>(null);

	const onSubmit = useCallback(async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();

		const form = event.currentTarget;
		const formData = new FormData(form);
		const honeypot = formData.get(HONEYPOT_FIELD);

		formData.delete(HONEYPOT_FIELD);

		if (typeof honeypot === 'string' && honeypot !== '') {
			setStatus('success');
			form.reset();

			return;
		}

		setStatus('submitting');
		setFieldErrors({});
		setErrorStatus(null);

		try {
			await submit(toValues(formData), formData);
			setStatus('success');

			if (resetOnSuccess) {
				form.reset();
			}
		} catch (error) {
			setFieldErrors(fieldErrorsFrom(error));
			setErrorStatus(statusFrom(error));
			setStatus('error');
		}
	}, [submit, resetOnSuccess]);

	const reset = useCallback(() => {
		setStatus('idle');
		setFieldErrors({});
		setErrorStatus(null);
	}, []);

	return {
		onSubmit,
		status,
		isSubmitting: status === 'submitting',
		isSuccess: status === 'success',
		isError: status === 'error',
		fieldErrors,
		errorStatus,
		reset,
		honeypotProps: {
			name: HONEYPOT_FIELD,
			type: 'text',
			tabIndex: -1,
			autoComplete: 'off',
			'aria-hidden': true,
			style: HONEYPOT_STYLE,
		},
	};
}
