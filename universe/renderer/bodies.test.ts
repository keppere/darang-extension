import { describe, expect, it } from 'vitest';
import { createSim, removeBody, setKind, setMass } from './bodies';
import { seedSolar } from './seeds';
import type { Body, Sim } from './types';

function solar(): { sim: Sim; named: (name: string) => Body } {
  const sim = createSim();
  seedSolar(sim);
  return { sim, named: name => sim.bodies.find(b => b.name === name)! };
}

describe('editing a named body', () => {
  it('takes the name away when the type changes', () => {
    const { sim, named } = solar();
    const sun = named('Sun');
    setKind(sim, sun, 'hole');
    expect(sun).toMatchObject({ kind: 'hole', name: undefined });
    const saturn = named('Saturn');
    setKind(sim, saturn, 'star');
    setKind(sim, saturn, 'planet');
    expect(saturn).toMatchObject({ kind: 'planet', name: undefined, ring: undefined });
  });

  it('takes the name away when so much mass is added that it ignites, and not before', () => {
    const { sim, named } = solar();
    const earth = named('Earth');
    setMass(sim, earth, 30);
    expect(earth).toMatchObject({ kind: 'planet', name: 'Earth' });
    setMass(sim, earth, 80);
    expect(earth).toMatchObject({ kind: 'star', name: undefined });
  });

  it('changes nothing when the type chosen is the one it has', () => {
    const { sim, named } = solar();
    const earth = named('Earth');
    const before = { ...earth };
    setKind(sim, earth, 'planet');
    expect(earth).toEqual(before);
  });

  it('removes a body without waiting for a step', () => {
    const { sim, named } = solar();
    const earth = named('Earth');
    removeBody(sim, earth);
    expect(sim.bodies).not.toContain(earth);
    expect(sim.bodies).toHaveLength(8);
  });
});
