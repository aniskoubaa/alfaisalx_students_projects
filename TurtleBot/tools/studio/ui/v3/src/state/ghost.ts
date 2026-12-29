/** The motion whose form is open, to be drawn on the map. Only drawn: nothing is sent from here. */
import { create } from 'zustand';
import type { Ghost } from '../logic/ghost';

export const useGhost = create<{ ghost: Ghost | null }>(() => ({ ghost: null }));
