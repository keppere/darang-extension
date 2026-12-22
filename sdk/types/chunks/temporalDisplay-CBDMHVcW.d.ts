import { Z as ZonePref, E as EpochUnit } from './temporal-BX8mcoCd.js';

interface TemporalPrefs {
    /** Zone instants are shown in: `system` (the OS zone) or an IANA name / `UTC` / fixed offset. */
    zone: ZonePref;
    /** `formatted` converts an instant to `zone`; `raw` shows what the database returned. */
    instantMode: 'formatted' | 'raw';
    /** Wall-clock columns carry no zone. `as-is` shows them untouched; any zone name reads them as that zone's clock. */
    wallClockAs: 'as-is' | (string & {});
}
/** What a grid export needs to write date/time cells the way the grid shows them. */
interface DisplayedTemporal {
    prefs: TemporalPrefs;
    epochColumns: Record<string, EpochUnit>;
}

export type { DisplayedTemporal as D, TemporalPrefs as T };
