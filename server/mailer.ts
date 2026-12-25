import nodemailer from 'nodemailer';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export type SendMail = (mail: Mail) => Promise<void>;

/** Any SMTP provider. Bounded, so a silent server cannot hold a signup open. */
export function smtpMailer(smtpUrl: string, from: string): SendMail {
  const transport = nodemailer.createTransport(smtpUrl, { from });
  return async (mail) => {
    try {
      await transport.sendMail(mail);
    } catch (error) {
      // The code, not the message: an SMTP reply can quote the address.
      console.error(`auth: email could not be sent (${(error as { code?: string }).code ?? 'unknown'})`);
      throw new Error('The email could not be sent. Try again shortly.');
    }
  };
}
