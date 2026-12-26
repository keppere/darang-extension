// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { EnvironmentIcon } from './icons';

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
