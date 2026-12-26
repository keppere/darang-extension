// @vitest-environment happy-dom
import type { ReactElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ApiClientIcon, CollectionIcon, EnvironmentIcon } from './icons';

afterEach(cleanup);

it('lights the plate of one stage only, and gives each mask on the page an id of its own', () => {
  const { container } = render(
    <>
      <EnvironmentIcon />
      <EnvironmentIcon stage="staging" />
    </>
  );
  const [all, staging] = container.querySelectorAll('svg');
  const opacities = (icon: Element) =>
    [...icon.children].map(plate => plate.getAttribute('opacity'));
  expect(opacities(all)).toEqual([null, null, null]);
  expect(opacities(staging)).toEqual(['0.28', null, '0.28']);
  const ids = [...container.querySelectorAll('mask')].map(({ id }) => id);
  expect(new Set(ids).size).toBe(4);
});

it('leaves out below 20 px what would run together', () => {
  const shapes = (icon: ReactElement, selector: string) =>
    render(icon).container.querySelectorAll(selector).length;
  expect(shapes(<CollectionIcon size={20} />, 'polygon')).toBe(2);
  expect(shapes(<CollectionIcon size={19} />, 'polygon')).toBe(0);
  expect(shapes(<ApiClientIcon size={24} />, '[stroke-width="5"]')).toBe(1);
  expect(shapes(<ApiClientIcon size={14} />, '[stroke-width="5"]')).toBe(0);
});
