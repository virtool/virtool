import TwoFactorCode from "@account/components/TwoFactorCode";
import TwoFactorPassword from "@account/components/TwoFactorPassword";
import TwoFactorRecoveryCodes from "@account/components/TwoFactorRecoveryCodes";
import { useEnableTotp, useLogout, useRegisterPasskey } from "@account/queries";
import { recentAuthenticationQueryOptions } from "@account/recentAuthentication";
import type { TotpEnrollment } from "@account/twoFactor";
import { usePasskeySupport } from "@app/passkeySupport";
import { getPasskeyNotice, type PasskeyNotice } from "@app/passkeys";
import { PasskeyNoticeText } from "@app/recentAuthentication";
import Button from "@base/Button";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { KeyRound, Smartphone } from "lucide-react";
import { useState } from "react";
import { useFollowAuthNextStep } from "../hooks";
import { WallContainer } from "./WallContainer";
import { WallTitle } from "./WallTitle";

const routeApi = getRouteApi("/mfa-enrollment");

type Step = "choice" | "password" | "code" | "codes" | "passkey";

const STEP_TEXT: Record<Step, { title: string; subtitle: string }> = {
	choice: {
		title: "Set up two-factor authentication",
		subtitle:
			"This Virtool instance requires two-factor authentication. Use an authenticator app or add a passkey.",
	},
	password: {
		title: "Set up an authenticator app",
		subtitle: "Enter your password to start.",
	},
	code: {
		title: "Connect your authenticator app",
		subtitle:
			"Scan the QR code with your authenticator app, or enter the setup key. Then enter the code that the app shows.",
	},
	codes: {
		title: "Save your recovery codes",
		subtitle:
			"Two-factor authentication is on. If you leave before you save these codes, make new ones in your account security settings.",
	},
	passkey: {
		title: "Passkey added",
		subtitle: "You can now use Virtool.",
	},
};

// Without passkey support there is no choice step to give the reason.
const PASSWORD_ONLY_SUBTITLE =
	"This Virtool instance requires two-factor authentication. Enter your password to start.";

/**
 * The wall for a user who must turn on TOTP or add a passkey before they can
 * use Virtool.
 *
 * A browser that cannot use passkeys goes directly to the TOTP steps.
 *
 * The secret and the recovery codes live only in this component's state, so
 * they go when it unmounts.
 */
export default function MfaEnrollment() {
	const { redirect } = routeApi.useSearch();
	const enableMutation = useEnableTotp();
	const logoutMutation = useLogout();
	const follow = useFollowAuthNextStep();
	const passkeySupport = usePasskeySupport();
	const registerMutation = useRegisterPasskey();
	const [choseTotp, setChoseTotp] = useState(false);
	const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
	const [confirmed, setConfirmed] = useState(false);
	const [acknowledged, setAcknowledged] = useState(false);
	const [continuing, setContinuing] = useState(false);
	const [continueError, setContinueError] = useState(false);

	// Registration reads the deadline before the ceremony, so it must already be
	// cached when the user clicks: a request on that path can cost the browser's
	// user activation.
	useQuery(recentAuthenticationQueryOptions());

	const step = getStep();
	const passkeyNotice = getRegisterNotice();
	const { title, subtitle } = STEP_TEXT[step];
	const isFirstStep = step === "password" && passkeySupport === "unavailable";
	const canSignOut = step === "choice" || step === "code" || isFirstStep;

	function getStep(): Step {
		if (registerMutation.data === "added") {
			return "passkey";
		}
		if (enrollment) {
			return confirmed ? "codes" : "code";
		}
		return choseTotp || passkeySupport === "unavailable"
			? "password"
			: "choice";
	}

	function getRegisterNotice(): PasskeyNotice | null {
		if (registerMutation.isError) {
			return getPasskeyNotice(registerMutation.error);
		}
		if (registerMutation.data === "confirmed") {
			return {
				message:
					"Your identity is confirmed. Select Add a passkey again to continue.",
				tone: "neutral",
			};
		}
		return null;
	}

	function onAddPasskey() {
		registerMutation.mutate(undefined, {
			onSuccess: (result) => {
				if (result === "added") {
					void onDone();
				}
			},
		});
	}

	function onBack() {
		enableMutation.reset();
		setChoseTotp(false);
	}

	function onPassword(password: string) {
		enableMutation.mutate({ password }, { onSuccess: setEnrollment });
	}

	async function onDone() {
		if (continuing) {
			return;
		}
		setContinuing(true);
		setContinueError(false);
		try {
			await follow(redirect);
		} catch {
			setContinueError(true);
			setContinuing(false);
		}
	}

	return (
		<WallContainer>
			<WallTitle
				title={title}
				subtitle={isFirstStep ? PASSWORD_ONLY_SUBTITLE : subtitle}
			/>
			{step === "choice" && (
				<div className="flex flex-col gap-2">
					<Button
						className="w-full"
						disabled={registerMutation.isPending}
						onClick={() => {
							registerMutation.reset();
							setChoseTotp(true);
						}}
					>
						<Smartphone aria-hidden size={16} />
						Use an authenticator app
					</Button>
					<Button
						className="w-full"
						disabled={
							passkeySupport !== "available" || registerMutation.isPending
						}
						onClick={onAddPasskey}
					>
						<KeyRound aria-hidden size={16} />
						{registerMutation.isPending
							? "Waiting for your passkey…"
							: "Add a passkey"}
					</Button>
					{passkeyNotice && <PasskeyNoticeText notice={passkeyNotice} />}
				</div>
			)}
			{step === "password" && (
				<TwoFactorPassword
					error={enableMutation.error}
					isPending={enableMutation.isPending}
					onBack={isFirstStep ? undefined : onBack}
					onSubmit={onPassword}
					submitLabel="Continue"
				/>
			)}
			{step === "code" && enrollment && (
				<TwoFactorCode
					enrollment={enrollment}
					onConfirmed={() => setConfirmed(true)}
				/>
			)}
			{step === "codes" && enrollment && (
				<TwoFactorRecoveryCodes
					acknowledged={acknowledged}
					codes={enrollment.backupCodes}
					onAcknowledgedChange={setAcknowledged}
					onDone={() => void onDone()}
				/>
			)}
			{step === "passkey" && (
				<Button
					color="blue"
					disabled={continuing}
					onClick={() => void onDone()}
				>
					Continue
				</Button>
			)}
			{continueError && (
				<p role="alert" className="mt-2 font-medium text-red-600">
					Virtool could not be reached. Try again.
				</p>
			)}
			{canSignOut && (
				<div className="mt-6 border-t border-gray-200 pt-6">
					<Button
						disabled={logoutMutation.isPending}
						onClick={() => logoutMutation.mutate()}
					>
						Sign out
					</Button>
				</div>
			)}
		</WallContainer>
	);
}
