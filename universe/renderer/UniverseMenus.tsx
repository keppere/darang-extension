import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button, Checkbox, SegmentedControl, Select } from '@host/renderer/ui';
import { describe, fmtMass, kindName } from './bodies';
import { project } from './camera';
import { placeTooltip, type Rect } from './layout';
import type { SceneName, SpawnTool, UniverseRunner } from './runner';
import type { Kind } from './types';

/** Re-render when the runner says something the UI shows has changed. */
function useRunnerChanges(runner: UniverseRunner): void {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => runner.subscribe(bump), [runner]);
}

/** Where a floating panel may be: as wide as the window, but clear of the title bar and the status bar, which cover it. */
function floatingBounds(): Rect {
  const pane = document.querySelector('[data-universe-tab]')?.getBoundingClientRect();
  return {
    left: 0,
    top: pane?.top ?? 0,
    right: window.innerWidth,
    bottom: pane?.bottom ?? window.innerHeight
  };
}

/**
 * A floating surface at a point (client coordinates), kept inside its bounds, closed by Escape or a press outside it. It
 * takes the focus while it is open and gives it back, so it can be used from the keyboard.
 */
function Floating({
  x,
  y,
  onClose,
  label,
  children
}: {
  x: number;
  y: number;
  onClose: () => void;
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const bounds = floatingBounds();
      el.style.maxHeight = `${bounds.bottom - bounds.top - 16}px`;
      setAt({
        left: Math.max(bounds.left + 8, Math.min(x, bounds.right - el.offsetWidth - 8)),
        top: Math.max(bounds.top + 8, Math.min(y, bounds.bottom - el.offsetHeight - 8))
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [x, y]);
  useLayoutEffect(() => {
    const el = ref.current;
    const before = document.activeElement;
    el?.focus({ preventScroll: true });
    return () => {
      if (el?.contains(document.activeElement) && before instanceof HTMLElement)
        before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element;
      // A Select's list is portaled to <body>, outside this panel: choosing an option is not a press outside.
      if (target.closest?.('[role="listbox"], [role="option"]')) return;
      if (!ref.current?.contains(target)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-universe-ui
      style={{ left: at.left, top: at.top }}
      className="bg-bg-elevated border-border text-text-primary fixed z-[60] flex w-[290px] flex-col gap-3 overflow-y-auto rounded-lg border p-3 text-xs shadow-lg outline-none"
    >
      {children}
    </div>,
    document.body
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-text-muted text-[11px] tracking-wide uppercase">{title}</span>
      {children}
    </div>
  );
}

/** A native range input (the app has no slider primitive yet), coloured with the accent token. */
function Range({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex items-center gap-2">
      <span className="text-text-secondary w-[88px] shrink-0">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={e => onChange(Number(e.target.value))}
        className="accent-accent min-w-0 flex-1"
      />
      <output className="text-text-muted w-[62px] shrink-0 text-right tabular-nums">
        {display}
      </output>
    </label>
  );
}

const SCENES: Array<{ value: SceneName; label: string }> = [
  { value: 'drift', label: 'Random drift' },
  { value: 'solar', label: 'Solar system (Sun + 8 planets)' },
  { value: 'orbits', label: 'Solar system + a star crashing in' }
];

const TOOLS: Array<{ value: SpawnTool; label: string }> = [
  { value: 'none', label: 'nothing' },
  { value: 'dust', label: 'dust' },
  { value: 'planet', label: 'planet' },
  { value: 'star', label: 'star' },
  { value: 'hole', label: 'hole' }
];

const SPEEDS = ['0.5', '1', '2', '4'] as const;

const MAX_DISTANCE = 2100;

/** The controls: right-click empty space. */
export function UniverseMainMenu({
  runner,
  x,
  y,
  onClose
}: {
  runner: UniverseRunner;
  x: number;
  y: number;
  onClose: () => void;
}) {
  useRunnerChanges(runner);
  const c = runner.controls;
  const zoom = runner.sim?.view.zoom ?? 1;
  return (
    <Floating x={x} y={y} onClose={onClose} label="Universe controls">
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" onClick={() => runner.set('paused', !c.paused)}>
          {c.paused ? 'Resume' : 'Pause'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            runner.rebuild();
            onClose();
          }}
        >
          New universe
        </Button>
      </div>
      <Select
        label="Scene"
        size="sm"
        value={c.scene}
        options={SCENES}
        onChange={e => {
          runner.set('scene', e.target.value as SceneName);
          onClose();
        }}
      />
      <SegmentedControl
        label="Speed"
        size="sm"
        ariaLabel="Simulation speed"
        value={String(c.speed) as (typeof SPEEDS)[number]}
        options={SPEEDS.map(s => ({ value: s, label: `${s}×` }))}
        onChange={v => runner.set('speed', Number(v) as 0.5 | 1 | 2 | 4)}
      />
      <SegmentedControl
        label="Drag on empty space throws out"
        size="sm"
        ariaLabel="What a drag on empty space makes"
        value={c.tool}
        options={TOOLS}
        onChange={v => runner.set('tool', v)}
      />
      <div className="flex flex-col gap-1.5">
        <Checkbox
          label="Trails"
          checked={c.trails}
          onChange={e => runner.set('trails', e.target.checked)}
        />
        <Checkbox
          label="Names"
          checked={c.names}
          onChange={e => runner.set('names', e.target.checked)}
        />
        <Checkbox
          label="New bodies arrive from the edges"
          checked={c.inflow}
          onChange={e => runner.set('inflow', e.target.checked)}
        />
      </div>
      <Section title="Draw distance (the physics still runs)">
        <Range
          label="Hide nearer than"
          value={c.near}
          min={0}
          max={MAX_DISTANCE}
          step={50}
          display={c.near <= 0 ? 'nothing' : `< ${c.near}`}
          onChange={v => runner.set('near', Math.min(v, c.far - 100))}
        />
        <Range
          label="Hide farther than"
          value={c.far}
          min={0}
          max={MAX_DISTANCE}
          step={50}
          display={c.far >= MAX_DISTANCE ? 'nothing' : `> ${c.far}`}
          onChange={v => runner.set('far', Math.max(v, c.near + 100))}
        />
      </Section>
      <Section title="Camera">
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => runner.resetCamera()}>
            Reset camera
          </Button>
          <span className="text-text-muted tabular-nums">zoom {(zoom * 100).toFixed(0)}%</span>
        </div>
      </Section>
      <p className="text-text-muted border-border border-t pt-2 leading-snug">
        Click an object to see where it came from (solid) and where it is going (dashed).
        Right-click one to edit it. Drag empty space to turn the camera; the wheel zooms toward the
        pointer. With a throw tool picked, hold Shift to turn instead. With the keyboard: Space
        pauses, the arrows turn, + and − zoom, Shift+F10 or the Menu key opens these controls.
      </p>
    </Floating>
  );
}

const KIND_OPTIONS: Array<{ value: Kind; label: string }> = [
  { value: 'dust', label: 'dust' },
  { value: 'planet', label: 'planet (dark)' },
  { value: 'star', label: 'star (burning)' },
  { value: 'dwarf', label: 'dark dwarf' },
  { value: 'hole', label: 'black hole' }
];

const MASS_MIN = 1e-5;
const MASS_MAX = 1500;
const massToSlider = (m: number): number =>
  !Number.isFinite(m) || m <= MASS_MIN
    ? 0
    : m >= MASS_MAX
      ? 100
      : (100 * Math.log(m / MASS_MIN)) / Math.log(MASS_MAX / MASS_MIN);
const sliderToMass = (v: number): number => MASS_MIN * Math.pow(MASS_MAX / MASS_MIN, v / 100);

/** Edit the selected object: right-click it. */
export function UniverseObjectMenu({
  runner,
  x,
  y,
  onClose
}: {
  runner: UniverseRunner;
  x: number;
  y: number;
  onClose: () => void;
}) {
  useRunnerChanges(runner);
  const b = runner.overlay.selected;
  if (!b || b.dead) return null;
  const speed = Math.hypot(b.vx, b.vy, b.vz);
  const title = `${b.name ? `${b.name} · ` : ''}${kindName(b.kind)} #${b.id}`;
  return (
    <Floating x={x} y={y} onClose={onClose} label={`Edit ${title}`}>
      <span className="text-sm font-semibold">{title}</span>
      <Select
        label="Type"
        size="sm"
        value={b.kind}
        options={KIND_OPTIONS}
        onChange={e => runner.editKind(e.target.value as Kind)}
      />
      <Range
        label="Mass"
        value={massToSlider(b.m)}
        min={0}
        max={100}
        step={0.25}
        display={fmtMass(b.m)}
        onChange={v => runner.editMass(sliderToMass(v))}
      />
      <Range
        label="Speed"
        value={Math.max(0.3, Math.min(120, speed))}
        min={0.3}
        max={120}
        step={0.1}
        display={`${speed.toFixed(1)} px/s`}
        onChange={v => runner.editSpeed(v)}
      />
      <Section title="Direction">
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              runner.beginAim('aim');
              onClose();
            }}
          >
            Aim at another object…
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              runner.beginAim('orbit');
              onClose();
            }}
          >
            Orbit another object…
          </Button>
          <Button size="sm" variant="secondary" onClick={() => runner.reverseSelected()}>
            Reverse
          </Button>
        </div>
      </Section>
      <Button
        size="sm"
        variant="danger"
        onClick={() => {
          runner.removeSelected();
          onClose();
        }}
      >
        Remove object
      </Button>
      <p className="text-text-muted border-border border-t pt-2 leading-snug">
        An orbit needs the right speed for the masses and the distance: “Orbit another object…”
        works it out.
      </p>
    </Floating>
  );
}

/**
 * A tooltip that follows the pointer while it is over a body, clear of the hint and of the selected body's card. The
 * selected body has none: its card says the same.
 */
export function UniverseTooltip({ runner, hidden }: { runner: UniverseRunner; hidden: boolean }) {
  useRunnerChanges(runner);
  // Always know where the pointer is, so the tooltip opens at it rather than in a corner until the pointer next moves.
  const [pointer, setPointer] = useState({ x: 0, y: 0 });
  const hover = runner.overlay.hover;
  useEffect(() => {
    const onMove = (e: PointerEvent) => setPointer({ x: e.clientX, y: e.clientY });
    window.addEventListener('pointermove', onMove, true);
    return () => window.removeEventListener('pointermove', onMove, true);
  }, []);
  const ref = useRef<HTMLDivElement>(null);
  // After every render: the text, the pointer and the card it has to stay clear of all move.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const at = placeTooltip(
      pointer,
      { width: el.offsetWidth, height: el.offsetHeight },
      floatingBounds(),
      [...document.querySelectorAll('[data-universe-footer] > *')].map(o =>
        o.getBoundingClientRect()
      )
    );
    el.style.left = `${at.left}px`;
    el.style.top = `${at.top}px`;
  });
  const sim = runner.sim;
  const { selected, aim } = runner.overlay;
  if (hidden || !hover || hover === selected || !sim || hover.dead || aim) return null;
  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      data-universe-ui
      className="bg-bg-elevated border-border text-text-secondary pointer-events-none fixed z-[60] max-w-[270px] rounded-md border px-2 py-1.5 text-xs whitespace-pre shadow-lg"
    >
      {describe(sim, hover).join('\n')}
    </div>,
    document.body
  );
}

/** What is selected and where it is going, and the aiming prompt. */
export function UniverseSelection({ runner }: { runner: UniverseRunner }) {
  useRunnerChanges(runner);
  // The numbers change every moment; read them again a few times a second while something is selected.
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const selected = runner.overlay.selected;
  useEffect(() => {
    if (!selected || selected.dead) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [selected, selected?.dead]);
  const sim = runner.sim;
  const aim = runner.overlay.aim;
  if (!selected || selected.dead || !sim) return null;
  const q = project(sim, selected);
  const speed = Math.hypot(selected.vx, selected.vy, selected.vz);
  const pr = runner.overlay.prediction;
  let way = '';
  if (pr && pr.body === selected) {
    const o = pr.other;
    way =
      pr.end === 'collision' && o
        ? `On course to hit ${o.name ?? `${o.kind} #${o.id}`} in ${pr.t.toFixed(0)} s`
        : pr.end === 'leaves'
          ? `Leaves the universe in ${pr.t.toFixed(0)} s`
          : 'Nothing in its way for the next 40 s';
  }
  return (
    <div
      data-universe-ui
      className="bg-bg-elevated border-border text-text-secondary pointer-events-auto ml-auto flex max-w-[320px] flex-col gap-0.5 rounded-lg border px-3 py-2 text-xs shadow-lg"
    >
      {aim && (
        <span className="text-accent font-medium">
          {aim === 'aim'
            ? 'Click another object to point it at that one'
            : 'Click the object it should orbit'}{' '}
          (Esc cancels)
        </span>
      )}
      <span className="text-text-primary font-semibold">
        {selected.name ? `${selected.name} · ` : ''}
        {kindName(selected.kind)} #{selected.id}
      </span>
      <span>
        mass {fmtMass(selected.m)} · speed {speed.toFixed(1)} px/s ·{' '}
        {q.front ? `${Math.round(q.dist)} px from you` : 'behind you'}
      </span>
      {way && <span>{way}</span>}
    </div>
  );
}
