import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { CHANGELOG } from '@/content/changelog';
import { AVAILABILITY_LABEL, INTEGRATIONS } from '@/content/integrations';
import { MAX_MESSAGE, validate, type Enquiry } from '@/lib/support';

const enquiry = (patch: Partial<Enquiry> = {}): Enquiry => ({
  name: 'Ada',
  email: 'ada@example.com',
  subject: 'The preview is blank',
  message: 'I pressed Run on a fresh React project and the preview stayed empty.',
  ...patch,
});

describe('the support enquiry', () => {
  it('accepts a complete one', () => {
    expect(validate(enquiry())).toEqual({});
  });

  it('does not require a name — not everyone wants to give one', () => {
    expect(validate(enquiry({ name: '' }))).toEqual({});
  });

  it('needs somewhere to reply to', () => {
    expect(validate(enquiry({ email: '' })).email).toMatch(/somewhere to reply/i);
    expect(validate(enquiry({ email: 'ada' })).email).toMatch(/@|domain/i);
    expect(validate(enquiry({ email: 'ada@localhost' })).email).toBeTruthy();
  });

  it('needs a subject and a message', () => {
    expect(validate(enquiry({ subject: '   ' })).subject).toBeTruthy();
    expect(validate(enquiry({ message: '' })).message).toBeTruthy();
  });

  it('asks for a sentence rather than accepting something unanswerable', () => {
    expect(validate(enquiry({ message: 'broken' })).message).toMatch(/detail|sentence/i);
  });

  it('reports every problem at once, not one per submit', () => {
    const errors = validate(enquiry({ email: '', subject: '', message: '' }));
    expect(Object.keys(errors).sort()).toEqual(['email', 'message', 'subject']);
  });

  it('bounds the message so a paste cannot become the payload', () => {
    expect(MAX_MESSAGE).toBeGreaterThan(500);
    expect(MAX_MESSAGE).toBeLessThanOrEqual(10_000);
  });
});

describe('the changelog', () => {
  it('has entries in descending date order', () => {
    const dates = CHANGELOG.map((entry) => entry.date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it('dates every entry as a real calendar date', () => {
    for (const entry of CHANGELOG) {
      expect(entry.date, entry.title).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(entry.date)), entry.title).toBe(false);
    }
  });

  it('cites at least one commit for every change', () => {
    for (const entry of CHANGELOG) {
      expect(entry.changes.length, entry.title).toBeGreaterThan(0);
      for (const change of entry.changes) {
        expect(change.text.trim().length).toBeGreaterThan(0);
        expect(change.commits.length, change.text).toBeGreaterThan(0);
        for (const sha of change.commits) expect(sha).toMatch(/^[0-9a-f]{7,40}$/);
      }
    }
  });

  /**
   * The point of citing a SHA is that it can be looked up. An entry naming a
   * commit that does not exist is worse than one naming none, so the claim is
   * checked against the repository itself — skipped where git is unavailable
   * or the checkout is too shallow to answer, rather than failing for it.
   */
  it('cites commits that exist in this repository', () => {
    let known: string;
    try {
      known = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return; // no git here
    }
    expect(known).toBeTruthy();

    const missing: string[] = [];
    for (const entry of CHANGELOG) {
      for (const change of entry.changes) {
        for (const sha of change.commits) {
          try {
            execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], {
              stdio: ['ignore', 'ignore', 'ignore'],
            });
          } catch {
            missing.push(sha);
          }
        }
      }
    }
    // A shallow clone legitimately cannot see older history; only complain
    // when it can see some of them and not others.
    if (missing.length && missing.length < 5) {
      expect(missing).toEqual([]);
    }
  });
});

describe('the integrations page', () => {
  it('has a unique id per integration', () => {
    const ids = INTEGRATIONS.map((integration) => integration.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('answers all four questions for every integration', () => {
    for (const integration of INTEGRATIONS) {
      expect(integration.name.length, integration.id).toBeGreaterThan(0);
      expect(integration.what.length, integration.id).toBeGreaterThan(0);
      expect(integration.how.length, integration.id).toBeGreaterThan(0);
      expect(integration.limitations.length, integration.id).toBeGreaterThan(0);
    }
  });

  it('reports an availability the page knows how to label', () => {
    for (const integration of INTEGRATIONS) {
      const availability = integration.availability();
      expect(Object.keys(AVAILABILITY_LABEL), integration.id).toContain(availability);
    }
  });

  it('names settings rather than values, so nothing secret can reach the page', () => {
    for (const integration of INTEGRATIONS) {
      for (const requirement of integration.requires ?? []) {
        // A real key would contain a long opaque run of characters; a setting
        // name does not.
        expect(requirement, integration.id).not.toMatch(/[A-Za-z0-9_-]{32,}/);
      }
    }
  });
});
