import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { useIsModalOpen, useThemeMode } from '@host/renderer/uiState';
import { project } from './camera';
import { readUniverseColors } from './colors';
import { attachUniverseKeys } from './keyboard';
import { attachUniversePointer, type UniverseMenuKind } from './pointer';
import { createRunner, type Controls, type UniverseRunner } from './runner';
import {
  UniverseMainMenu,
  UniverseObjectMenu,
  UniverseSelection,
  UniverseTooltip
} from './UniverseMenus';
import './universe.css';

/** What the e2e specs may reach (set on `window`, the way `e2eSqlEditor` is): the bodies as they are drawn, and the state. */
interface UniverseTestHook {
  /** Every body that is drawn, where it is drawn (tab coordinates). */
  bodies: () => Array<{ id: number; kind: string; name?: string; x: number; y: number; r: number }>;
  /** The real positions and velocities of the bodies, by id (world coordinates). */
  world: () => Array<{
    id: number;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
  }>;
  selected: () => number | null;
  aiming: () => 'aim' | 'orbit' | false;
  controls: () => Controls;
  view: () => { yaw: number; pitch: number; zoom: number };
  origin: () => { left: number; top: number };
  /** Freeze the universe, so a test can aim at a body and rely on it staying where it is. */
  freeze: () => void;
  count: () => number;
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
const readReducedMotion = () => window.matchMedia(REDUCED_MOTION).matches;

/** Whether the window is on screen and in front: a hidden or unfocused window does not need a moving sky. */
function useWindowActive(): boolean {
  const [active, setActive] = useState(() => !document.hidden && document.hasFocus());
  useEffect(() => {
    const update = () => setActive(!document.hidden && document.hasFocus());
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
    };
  }, []);
  return active;
}

/**
 * The Universe tab: bodies of every size under real gravity, seen in perspective.
 *
 * Two canvases fill the pane (a drawing, and an overlay for the selected body's path, names and the throw). The pane's
 * own pointer layer (see `attachUniversePointer`) takes the clicks, drags and the wheel, and it can take the focus for the
 * keys (`attachUniverseKeys`). The universe moves only while
 * this tab is the one in front, the window is in front and no dialog is open: an inactive tab stays mounted (its sky is
 * kept), but offscreen, so it must not keep running. With the OS asking for reduced motion it starts paused, still
 * looked at and edited, and moves when you press Resume.
 */
export function UniverseTab({ isActive }: TabViewProps<'universe'>) {
  const computedTheme = useThemeMode();
  const modalOpen = useIsModalOpen();
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, readReducedMotion);
  const windowActive = useWindowActive();
  const paneRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const [runner, setRunner] = useState<UniverseRunner | null>(null);
  const hintId = useId();
  const [menu, setMenu] = useState<{ kind: UniverseMenuKind; x: number; y: number } | null>(null);
  // The runner is made once per mount and reads what the page looks like at that moment through these.
  const startColors = useEffectEvent(() => readUniverseColors(computedTheme !== 'light'));
  const startsPaused = useEffectEvent(() => reducedMotion);

  // One runner per mount: StrictMode mounts twice in development, so everything is undone in the cleanup.
  useEffect(() => {
    const pane = paneRef.current;
    const canvas = canvasRef.current;
    const overlay = overlayRef.current;
    if (!pane || !canvas || !overlay) return;
    const next = createRunner(canvas, overlay, startColors());
    if (startsPaused()) next.set('paused', true);
    const fit = () => {
      next.resize(pane.offsetWidth, pane.offsetHeight);
      next.setHover(null); // the bodies moved under the pointer, and its tooltip would hang where it was
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(pane);

    const hook: UniverseTestHook = {
      bodies: () => {
        const sim = next.sim;
        if (!sim) return [];
        return sim.bodies
          .map(b => ({ b, q: project(sim, b) }))
          .filter(
            ({ q }) => q.front && q.x >= 0 && q.y >= 0 && q.x <= sim.p.width && q.y <= sim.p.height
          )
          .map(({ b, q }) => ({
            id: b.id,
            kind: b.kind,
            name: b.name,
            x: q.x,
            y: q.y,
            r: b.r * q.s
          }));
      },
      world: () =>
        next.sim?.bodies.map(b => ({
          id: b.id,
          x: b.x,
          y: b.y,
          z: b.z,
          vx: b.vx,
          vy: b.vy,
          vz: b.vz
        })) ?? [],
      selected: () => next.overlay.selected?.id ?? null,
      aiming: () => next.overlay.aim,
      controls: () => ({ ...next.controls }),
      view: () => {
        const v = next.sim?.view;
        return { yaw: v?.yaw ?? 0, pitch: v?.pitch ?? 0, zoom: v?.zoom ?? 1 };
      },
      origin: () => {
        const r = pane.getBoundingClientRect();
        return { left: r.left, top: r.top };
      },
      freeze: () => next.set('paused', true),
      count: () => next.sim?.bodies.length ?? 0
    };
    const w = window as unknown as { e2eUniverse?: UniverseTestHook };
    w.e2eUniverse = hook;
    setRunner(next);

    return () => {
      observer.disconnect();
      next.destroy();
      setRunner(null);
      setMenu(null);
      if (w.e2eUniverse === hook) delete w.e2eUniverse;
    };
  }, []);

  // A theme change re-reads the colours once the new theme's tokens are in effect.
  const themeSeen = useRef(computedTheme);
  useEffect(() => {
    if (themeSeen.current === computedTheme) return;
    themeSeen.current = computedTheme;
    const handle = requestAnimationFrame(() =>
      runner?.setColors(readUniverseColors(computedTheme !== 'light'))
    );
    return () => cancelAnimationFrame(handle);
  }, [computedTheme, runner]);

  // Move only while it is seen: this tab in front, the window in front, no dialog over it.
  const moving = isActive && windowActive && !modalOpen;
  useEffect(() => {
    runner?.setRunning(moving);
  }, [moving, runner]);
  // Leaving the tab closes its menu: the menu is a floating panel and must not outlive the tab it belongs to.
  if (!isActive && menu) setMenu(null);

  const openMenu = useCallback(
    (kind: UniverseMenuKind, x: number, y: number) => setMenu({ kind, x, y }),
    []
  );
  const closeMenu = useCallback(() => setMenu(null), []);

  // The sky can be clicked, turned and edited only while it is the live tab.
  useEffect(() => {
    const pane = paneRef.current;
    if (!moving || !pane || !runner) return;
    const detachPointer = attachUniversePointer(pane, runner, { openMenu });
    const detachKeys = attachUniverseKeys(pane, runner, {
      openControls: (x, y) => openMenu('main', x, y)
    });
    return () => {
      detachPointer();
      detachKeys();
    };
  }, [moving, runner, openMenu]);

  return (
    <div
      ref={paneRef}
      role="region"
      aria-label="Universe"
      aria-describedby={hintId}
      tabIndex={0}
      data-universe-tab
      className="bg-bg-base focus-visible:ring-border-focus relative h-full w-full overflow-hidden outline-none select-none focus-visible:ring-2 focus-visible:ring-inset"
    >
      <canvas
        ref={canvasRef}
        data-universe
        className="pointer-events-none absolute top-0 left-0"
        aria-hidden="true"
      />
      <canvas
        ref={overlayRef}
        data-universe-overlay
        className="pointer-events-none absolute top-0 left-0"
        aria-hidden="true"
      />
      {/* One row, so the hint and the card of the selected body never lie over each other. An open menu has the pane to
          itself: it says the same about the body as the card does. */}
      <div
        data-universe-footer
        className={`pointer-events-none absolute inset-x-3 bottom-2 z-[55] flex-wrap items-end justify-between gap-x-4 gap-y-2 ${menu ? 'hidden' : 'flex'}`}
      >
        <p id={hintId} className="text-text-muted min-w-[180px] flex-1 text-xs">
          Click an object to follow it · right-click to edit it, or for the controls · drag to turn
          · wheel to zoom · keys: Space pauses, arrows turn, + and − zoom, Shift+F10 opens the
          controls
        </p>
        {runner && moving && <UniverseSelection runner={runner} />}
      </div>
      {runner && moving && (
        <>
          <UniverseTooltip runner={runner} hidden={!!menu} />
          {menu?.kind === 'main' && (
            <UniverseMainMenu runner={runner} x={menu.x} y={menu.y} onClose={closeMenu} />
          )}
          {menu?.kind === 'object' && (
            <UniverseObjectMenu runner={runner} x={menu.x} y={menu.y} onClose={closeMenu} />
          )}
        </>
      )}
    </div>
  );
}
