// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { BarGaugeRenderer } from './TableLogRenderers';

afterEach(cleanup);

function renderGauge(fieldConfig: { unit?: string; decimals?: number }) {
  render(
    <BarGaugeRenderer
      rows={[{ name: 'Seats', used: 58 }]}
      fields={[
        { name: 'name', type: 'text' },
        { name: 'used', type: 'int' }
      ]}
      fieldConfig={fieldConfig}
      getSeriesColor={() => 'red'}
    />
  );
}

describe('BarGaugeRenderer', () => {
  it('writes a whole number with the chosen decimals when it has a unit', () => {
    renderGauge({ unit: 'percent', decimals: 0 });
    expect(screen.getByText('58%')).toBeTruthy();
  });

  it('writes a whole number without a unit as it is', () => {
    renderGauge({ decimals: 2 });
    expect(screen.getByText('58')).toBeTruthy();
  });
});
