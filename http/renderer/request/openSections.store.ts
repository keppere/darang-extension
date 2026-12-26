import { create } from 'zustand';
import type { SectionId } from './problemPlaces';

interface OpenSection {
  section: SectionId;
  /** The sections of a WebSocket say nothing about those of a request. */
  isSocket: boolean;
}

/** The section the user had open, by request: its tab is unmounted while another place such as Home is shown. In memory only. */
export const useOpenSections = create<{ sections: Readonly<Record<string, OpenSection>> }>(() => ({
  sections: {}
}));

export const rememberSection = (requestId: string, open: OpenSection): void =>
  useOpenSections.setState(({ sections }) => ({ sections: { ...sections, [requestId]: open } }));
