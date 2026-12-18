import { useLogout } from "@account/queries";
import Button from "@base/Button";
import Field, { FieldError, FieldLabel } from "@base/Field";
import { InputPassword } from "@base/Input";
import { getPasswordMismatchError, usePasswordRules } from "@forms/password";
import { getRouteApi } from "@tanstack/react-router";
import { FORBIDDEN_ERROR_NAME } from "@virtool/contracts";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { getAuthNextStep } from "../authStep";
import { getWallErrorMessage } from "../errors";
import { useFollowAuthNextStep } from "../hooks";
import { useChangeRequiredPassword } from "../queries";
import { WallContainer } from "./WallContainer";
import { WallTitle } from "./WallTitle";

const routeApi = getRouteApi("/password-change");

type FormValues = {
	oldPassword: string;
	password: string;
	confirmPassword: string;
};

/**
 * The wall for a user whose password breaks the password policy. They must
 * replace it before they can use Virtool.
 */
export default function PasswordChange() {
	const { redirect } = routeApi.useSearch();
	const mutation = useChangeRequiredPassword();
	const logoutMutation = useLogout();
	const follow = useFollowAuthNextStep();
	const passwordRules = usePasswordRules();
	const [continueFailed, setContinueFailed] = useState(false);
	const {
		formState: { errors, isSubmitting },
		getValues,
		handleSubmit,
		register,
	} = useForm<FormValues>();

	async function onContinue() {
		setContinueFailed(false);
		await follow(redirect).catch(() => setContinueFailed(true));
	}

	async function onSubmit({ oldPassword, password }: FormValues) {
		try {
			await mutation.mutateAsync({ oldPassword, password });
		} catch (error) {
			// The session ended, or another tab already changed the password.
			const isPrincipalChanged =
				getAuthNextStep(error) !== null ||
				(error instanceof Error && error.name === FORBIDDEN_ERROR_NAME);
			if (isPrincipalChanged) {
				await follow(redirect).catch(() => undefined);
			}
			return;
		}
		await onContinue();
	}

	if (mutation.isSuccess) {
		return (
			<WallContainer>
				<WallTitle
					title="Password changed"
					subtitle={
						continueFailed
							? "Virtool could not be reached. Try again."
							: "Please wait…"
					}
				/>
				{continueFailed && (
					<Button color="blue" onClick={() => void onContinue()}>
						Continue to Virtool
					</Button>
				)}
			</WallContainer>
		);
	}

	return (
		<WallContainer>
			<WallTitle
				title="Change your password"
				subtitle="Your password does not obey the password policy of this Virtool instance. Choose a new password to continue. Other browsers are signed out."
			/>
			<form onSubmit={handleSubmit(onSubmit)}>
				<Field>
					<FieldLabel>Current password</FieldLabel>
					<InputPassword
						autoComplete="current-password"
						aria-required
						{...register("oldPassword", {
							required: "Please provide your current password",
						})}
					/>
					<FieldError errors={[errors.oldPassword]} />
				</Field>
				<Field>
					<FieldLabel>New password</FieldLabel>
					<InputPassword
						autoComplete="new-password"
						aria-required
						{...register("password", passwordRules)}
					/>
					<FieldError errors={[errors.password]} />
				</Field>
				<Field>
					<FieldLabel>Confirm new password</FieldLabel>
					<InputPassword
						autoComplete="new-password"
						aria-required
						{...register("confirmPassword", {
							required: "Please confirm the password",
							validate: (value) =>
								getPasswordMismatchError(getValues("password"), value) ?? true,
						})}
					/>
					<FieldError errors={[errors.confirmPassword]} />
				</Field>
				<Button type="submit" color="blue" disabled={isSubmitting}>
					Change password
				</Button>
				{mutation.isError && (
					<p role="alert" className="mt-2 font-medium text-red-600">
						{getWallErrorMessage(
							mutation.error,
							"Your password could not be changed. Try again.",
						)}
					</p>
				)}
			</form>
			<div className="mt-6 border-t border-gray-200 pt-6">
				<Button
					disabled={logoutMutation.isPending}
					onClick={() => logoutMutation.mutate()}
				>
					Cancel and sign out
				</Button>
			</div>
		</WallContainer>
	);
}
