// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@host/renderer/cloudDocuments', () => ({ useScopedCloudDocuments: () => [] }));
vi.mock('../single/moveRequest', () => ({ moveRequestTo: vi.fn(), moveRequestToNew: vi.fn() }));

import { SaveToCollection } from './SaveToCollection';

afterEach(cleanup);

it('says what it is for before anything is chosen', () => {
  render(<SaveToCollection requestRef={{ collectionId: 'scratch', requestId: 'r1' }} />);
  expect(screen.getByLabelText('Save to a collection').textContent).toContain(
    'Save to a collection…'
  );
});
