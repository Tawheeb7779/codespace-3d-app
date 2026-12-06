/**
 * The support enquiry, apart from the component that renders it.
 *
 * Validation lives here so it can be tested without a DOM, and so the rules
 * are one thing rather than a condition repeated in three places.
 */

export interface Enquiry {
  name: string;
  email: string;
  subject: string;
  message: string;
}

export type EnquiryErrors = Partial<Record<keyof Enquiry, string>>;

/** Where enquiries are posted, or null when the deployment has not said. */
export function supportEndpoint(): string | null {
  const configured = import.meta.env.VITE_SUPPORT_ENDPOINT;
  if (typeof configured !== 'string') return null;
  const url = configured.trim();
  if (!url) return null;
  // https only: an enquiry carries an email address and whatever the person
  // chose to tell us, and a plaintext scheme would put both on the wire.
  return /^https:\/\//.test(url) ? url : null;
}

export const SUPPORT_SETTING = 'VITE_SUPPORT_ENDPOINT';

/**
 * Errors by field, empty when the enquiry is fine.
 *
 * The messages say what to do rather than what went wrong. "Enter an email
 * address we can reply to" is actionable; "Invalid input" is a shrug.
 */
export function validate(enquiry: Enquiry): EnquiryErrors {
  const errors: EnquiryErrors = {};

  const email = enquiry.email.trim();
  if (!email) {
    errors.email = 'Enter an email address, so there is somewhere to reply.';
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = 'That address is missing an @ or a domain.';
  }

  if (!enquiry.subject.trim()) {
    errors.subject = 'Give it a subject — one line is enough.';
  }

  const message = enquiry.message.trim();
  if (!message) {
    errors.message = 'Describe what happened.';
  } else if (message.length < 20) {
    // Short enough to be unanswerable is worse for the sender than being
    // asked for a sentence more.
    errors.message = 'A little more detail will get a better answer — at least a sentence.';
  }

  return errors;
}

export const MAX_MESSAGE = 4000;
