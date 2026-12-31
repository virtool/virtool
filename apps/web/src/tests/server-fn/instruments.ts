import type { Instrument } from "@virtool/contracts";
import { type Mock, vi } from "vitest";

/**
 * Mock handles for the `@server/instruments/functions` server-fn module, wired
 * in globally from `tests/serverFnMocks.ts`.
 */
export const instrumentServerFnMocks = {
	findInstrumentsFn: vi.fn(),
	updateInstrumentFn: vi.fn(),
};

/** Sets up findInstruments to resolve with the given instruments. */
export function mockFindInstruments(instruments: Instrument[]): Mock {
	instrumentServerFnMocks.findInstrumentsFn.mockResolvedValue(instruments);
	return instrumentServerFnMocks.findInstrumentsFn;
}

/** Sets up updateInstrument to resolve with the given instrument. */
export function mockUpdateInstrument(instrument: Instrument): Mock {
	instrumentServerFnMocks.updateInstrumentFn.mockResolvedValue(instrument);
	return instrumentServerFnMocks.updateInstrumentFn;
}
