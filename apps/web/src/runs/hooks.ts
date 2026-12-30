import { useFetchAccount } from "@account/account";
import type { GroupMinimal } from "@virtool/contracts";
import { useFetchInstruments } from "./queries";
import { getBlockingGroups } from "./utils";

/** The instrument ownership rules, as they apply to the signed-in user. */
export type InstrumentGate = {
	/**
	 * Get the owning groups that keep the user from using an instrument, or an
	 * empty list when the user may use it. An instrument that is unknown or not
	 * loaded doesn't block, because the server checks again.
	 */
	getBlockingGroups: (serial: string | undefined) => GroupMinimal[];

	isPending: boolean;
};

/**
 * Check which instruments the signed-in user may create samples from and claim
 * runs on.
 */
export function useInstrumentGate(): InstrumentGate {
	const { data: account, isPending: isPendingAccount } = useFetchAccount();
	const { data: instruments, isPending: isPendingInstruments } =
		useFetchInstruments();

	return {
		getBlockingGroups: (serial) => {
			const instrument = instruments?.find((item) => item.serial === serial);

			return account && instrument
				? getBlockingGroups(account, instrument)
				: [];
		},
		isPending: isPendingAccount || isPendingInstruments,
	};
}
