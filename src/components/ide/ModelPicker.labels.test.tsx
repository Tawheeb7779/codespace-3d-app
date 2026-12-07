import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ModelPicker } from '@/components/ide/ModelPicker';
import { PROVIDERS } from '@/lib/ai/providers';

/**
 * Two controls, two names.
 *
 * The chosen model and the list filter both used to be labelled "Model".
 * Nothing crashed: the dialog simply had two different inputs answering to one
 * name, so a screen reader announced the same thing twice, and anyone typing a
 * model id into the first field they found was filtering a list rather than
 * choosing anything. Where the list loaded there was no way to name a model
 * the provider had not published yet.
 *
 * jsdom does no layout, so what is pinned here is the part a refactor breaks:
 * the accessible names, which control goes to which handler, and that both are
 * reachable from the keyboard in a sensible order.
 */

const provider = PROVIDERS.find((record) => record.discovery === 'openai-compatible')!;
const generic = PROVIDERS.find((record) => record.discovery === 'none')!;

function setup(onSelect = vi.fn(), selected = 'gpt-4o-mini') {
  render(
    <ModelPicker
      provider={provider}
      baseUrl="https://example.invalid/v1"
      apiKey="test-key"
      selected={selected}
      onSelect={onSelect}
    />,
  );
  return onSelect;
}

describe('the model picker', () => {
  it('names the chosen model and the filter differently', async () => {
    setup();
    // `getByLabel` throws when a name matches more than one control, so this
    // assertion is the duplicate-label check as much as it is a lookup.
    expect(screen.getByLabelText('Model')).toBeInTheDocument();
    expect(screen.getByLabelText('Filter models')).toBeInTheDocument();
    expect(screen.getByLabelText('Model')).not.toBe(screen.getByLabelText('Filter models'));
  });

  it('shows the chosen model in the field that is named for it', () => {
    setup(vi.fn(), 'o4-mini');
    expect(screen.getByLabelText('Model')).toHaveValue('o4-mini');
  });

  it('reports a model typed into the Model field', async () => {
    const user = userEvent.setup();
    const onSelect = setup(vi.fn(), '');
    await user.type(screen.getByLabelText('Model'), 'x');
    expect(onSelect).toHaveBeenCalledWith('x');
  });

  it('does not change the model when the filter is typed into', async () => {
    const user = userEvent.setup();
    const onSelect = setup();
    await user.type(screen.getByLabelText('Filter models'), 'sonnet');
    // The whole bug in one assertion: filtering is not choosing.
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('reaches both fields by keyboard, model first', async () => {
    const user = userEvent.setup();
    setup();
    await user.tab();
    expect(screen.getByLabelText('Model')).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText('Filter models')).toHaveFocus();
  });

  it('still offers a single Model field for a provider with no list', () => {
    render(
      <ModelPicker
        provider={generic}
        baseUrl=""
        apiKey="test-key"
        selected="claude-sonnet-5"
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('Model')).toHaveValue('claude-sonnet-5');
    expect(screen.queryByLabelText('Filter models')).not.toBeInTheDocument();
  });
});
