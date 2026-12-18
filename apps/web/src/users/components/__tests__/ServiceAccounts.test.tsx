import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount, createFakeApiKey } from "@tests/fake/account";
import { createFakePermissions } from "@tests/fake/permissions";
import { createFakeUser } from "@tests/fake/user";
import { mockListGroups } from "@tests/server-fn/groups";
import {
	mockGetServiceAccount,
	mockListServiceAccounts,
	serviceAccountServerFnMocks,
} from "@tests/server-fn/serviceAccounts";
import { mockGetAccount, mockGetUser } from "@tests/server-fn/users";
import { renderRoute, renderWithRouter } from "@tests/setup";
import ServiceAccountDetail from "@users/components/ServiceAccountDetail";
import ServiceAccounts from "@users/components/ServiceAccounts";
import UserDetail from "@users/components/UserDetail";
import type { ServiceAccount } from "@virtool/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

function createFakeServiceAccount(
	overrides?: Partial<ServiceAccount>,
): ServiceAccount {
	const { active, groups, id, permissions, primaryGroup, username } =
		createFakeUser({ groups: [], ...overrides });
	return { active, groups, id, permissions, primaryGroup, username };
}

beforeEach(() => {
	mockGetAccount(createFakeAccount({ administratorRole: "full" }));
	mockListGroups([]);
});

describe("<ServiceAccounts />", () => {
	it("lists accounts with their status", async () => {
		mockListServiceAccounts([
			createFakeServiceAccount({ username: "uploader" }),
			createFakeServiceAccount({ active: false, username: "old_robot" }),
		]);

		await renderWithRouter(
			<ServiceAccounts direction="ascending" setDirection={vi.fn()} />,
		);

		const row = (await screen.findByText("old_robot")).closest("tr");
		expect(within(row as HTMLElement).getByText("Deactivated")).toBeVisible();
		expect(screen.getByRole("link", { name: "uploader" })).toBeVisible();
	});

	it("sorts by username in either direction", async () => {
		mockListServiceAccounts([
			createFakeServiceAccount({ username: "alpha" }),
			createFakeServiceAccount({ username: "beta" }),
		]);
		const { router } = await renderRoute("/administration/service-accounts", {
			account: createFakeAccount({ administratorRole: "full" }),
		});

		function getUsernames() {
			return screen
				.getAllByRole("link", { name: /^(alpha|beta)$/ })
				.map((link) => link.textContent);
		}

		await screen.findByText("alpha");
		expect(getUsernames()).toEqual(["alpha", "beta"]);

		await userEvent.click(screen.getByRole("button", { name: "Username" }));

		await waitFor(() => expect(getUsernames()).toEqual(["beta", "alpha"]));
		expect(
			screen.getByRole("columnheader", { name: "Username" }),
		).toHaveAttribute("aria-sort", "descending");
		expect(router.state.location.search).toEqual({ direction: "descending" });

		await userEvent.click(screen.getByRole("button", { name: "Username" }));

		await waitFor(() => expect(getUsernames()).toEqual(["alpha", "beta"]));
	});

	it("creates an account and opens it", async () => {
		mockListServiceAccounts([]);
		serviceAccountServerFnMocks.createServiceAccountFn.mockResolvedValue(
			createFakeServiceAccount({ id: 7 }),
		);
		const { router } = await renderWithRouter(
			<ServiceAccounts direction="ascending" setDirection={vi.fn()} />,
		);

		await userEvent.click(
			await screen.findByRole("button", { name: "Create" }),
		);
		await userEvent.type(screen.getByLabelText("Username"), "Uploader");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/administration/service-accounts/7",
			),
		);
		expect(
			serviceAccountServerFnMocks.createServiceAccountFn,
		).toHaveBeenCalledWith({
			data: { username: "uploader", groups: [], primaryGroup: null },
		});
	});

	it("shows why an account was refused", async () => {
		mockListServiceAccounts([]);
		serviceAccountServerFnMocks.createServiceAccountFn.mockRejectedValue(
			new Error("Username is already in use."),
		);
		await renderWithRouter(
			<ServiceAccounts direction="ascending" setDirection={vi.fn()} />,
		);

		await userEvent.click(
			await screen.findByRole("button", { name: "Create" }),
		);
		await userEvent.type(screen.getByLabelText("Username"), "uploader");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		expect(
			await screen.findByText("Username is already in use."),
		).toBeVisible();
	});
});

describe("<ServiceAccountDetail />", () => {
	it("creates a key limited to the account's permissions", async () => {
		const account = createFakeServiceAccount({
			permissions: createFakePermissions({ upload_file: true }),
		});
		mockGetServiceAccount(account);
		serviceAccountServerFnMocks.createServiceAccountApiKeyFn.mockResolvedValue({
			...createFakeApiKey(),
			key: "secret",
		});
		await renderWithRouter(<ServiceAccountDetail userId={account.id} />);

		await userEvent.click(
			await screen.findByRole("button", { name: "Create" }),
		);
		const dialog = await screen.findByRole("dialog");
		await userEvent.type(within(dialog).getByLabelText("Name"), "transfer");
		await userEvent.click(
			within(dialog).getByRole("checkbox", { name: "upload_file" }),
		);
		// The administrator can do this, but the service account can't.
		await userEvent.click(
			within(dialog).getByRole("checkbox", { name: "create_ref" }),
		);
		await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

		expect(await screen.findByRole("textbox", { name: "API key" })).toHaveValue(
			"secret",
		);
		expect(
			serviceAccountServerFnMocks.createServiceAccountApiKeyFn,
		).toHaveBeenCalledWith({
			data: {
				userId: account.id,
				name: "transfer",
				permissions: expect.objectContaining({
					create_ref: false,
					upload_file: true,
				}),
			},
		});
	});

	it("edits and deletes the account's keys", async () => {
		const account = createFakeServiceAccount();
		const key = createFakeApiKey();
		mockGetServiceAccount(account, [key]);
		serviceAccountServerFnMocks.deleteServiceAccountApiKeyFn.mockResolvedValue(
			null,
		);
		serviceAccountServerFnMocks.updateServiceAccountApiKeyFn.mockResolvedValue(
			key,
		);
		await renderWithRouter(<ServiceAccountDetail userId={account.id} />);

		await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
		const dialog = await screen.findByRole("dialog");
		await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(
				serviceAccountServerFnMocks.updateServiceAccountApiKeyFn,
			).toHaveBeenCalledWith({
				data: {
					userId: account.id,
					keyId: key.id,
					permissions: key.permissions,
				},
			}),
		);
		await userEvent.keyboard("{Escape}");
		await userEvent.click(
			await screen.findByRole("button", { name: "Delete" }),
		);

		await waitFor(() =>
			expect(
				serviceAccountServerFnMocks.deleteServiceAccountApiKeyFn,
			).toHaveBeenCalledWith({ data: { userId: account.id, keyId: key.id } }),
		);
	});

	it("deactivates the account", async () => {
		const account = createFakeServiceAccount();
		mockGetServiceAccount(account);
		serviceAccountServerFnMocks.updateServiceAccountFn.mockResolvedValue(
			account,
		);
		await renderWithRouter(<ServiceAccountDetail userId={account.id} />);

		await userEvent.click(
			await screen.findByRole("button", { name: "Deactivate" }),
		);

		await waitFor(() =>
			expect(
				serviceAccountServerFnMocks.updateServiceAccountFn,
			).toHaveBeenCalledWith({ data: { userId: account.id, active: false } }),
		);
	});
});

describe("<ConvertToServiceAccount />", () => {
	it("converts only after confirmation, and opens the service account", async () => {
		const user = createFakeUser({ id: 9, username: "uploader" });
		mockGetUser(user.id, user);
		const convert =
			serviceAccountServerFnMocks.convertUserToServiceAccountFn.mockResolvedValue(
				createFakeServiceAccount({ id: 9 }),
			);
		const { router } = await renderWithRouter(<UserDetail userId={9} />);

		await userEvent.click(
			await screen.findByRole("button", { name: "Convert" }),
		);
		const dialog = await screen.findByRole("alertdialog");
		expect(within(dialog).getByText(/can’t be undone/)).toBeVisible();
		expect(convert).not.toHaveBeenCalled();

		await userEvent.click(
			within(dialog).getByRole("button", { name: "Convert" }),
		);

		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/administration/service-accounts/9",
			),
		);
		expect(convert).toHaveBeenCalledWith({ data: { userId: 9 } });
	});
});
