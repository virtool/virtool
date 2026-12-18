import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeAccount, createFakeApiKey } from "@tests/fake/account";
import { createFakeGroup } from "@tests/fake/groups";
import { createFakePermissions } from "@tests/fake/permissions";
import { createFakeUser } from "@tests/fake/user";
import { mockListGroups } from "@tests/server-fn/groups";
import {
	mockGetServiceAccount,
	mockListServiceAccounts,
} from "@tests/server-fn/serviceAccounts";
import { mockGetAccount, mockGetUser } from "@tests/server-fn/users";
import { renderRoute } from "@tests/setup";
import { takeShot } from "@tests/shot";
import type { ServiceAccount } from "@virtool/contracts";
import { beforeEach, it } from "vitest";
import { page } from "vitest/browser";

const account = createFakeAccount({
	administratorRole: "full",
	username: "admin",
});
const group = createFakeGroup({ name: "Data Management" });
const permissions = createFakePermissions({
	create_sample: true,
	upload_file: true,
});

const uploader: ServiceAccount = {
	active: true,
	groups: [group],
	id: 7,
	permissions,
	primaryGroup: group,
	username: "cph_upload",
};

beforeEach(() => {
	mockGetAccount(account);
	mockListGroups([group, createFakeGroup({ name: "Diagnostics" })]);
	mockListServiceAccounts([
		uploader,
		{
			...uploader,
			active: false,
			id: 8,
			primaryGroup: null,
			username: "lims_sync",
		},
	]);
	mockGetServiceAccount(uploader, [
		createFakeApiKey({
			createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
			name: "Data transfer",
			permissions,
		}),
	]);
});

it("service accounts list", async () => {
	await renderRoute("/administration/service-accounts", { account });
	await screen.findByText("cph_upload");

	await takeShot();
});

it("service account create", async () => {
	await renderRoute("/administration/service-accounts", { account });
	await userEvent.click(await screen.findByRole("button", { name: "Create" }));
	await userEvent.type(await screen.findByLabelText("Username"), "robot");

	await takeShot();
});

it("service account detail", async () => {
	await renderRoute("/administration/service-accounts/7", { account });
	await screen.findByText("Data transfer");

	await takeShot();
});

it("service account create key", async () => {
	await renderRoute("/administration/service-accounts/7", { account });
	await screen.findByText("Data transfer");
	await userEvent.click(await screen.findByRole("button", { name: "Create" }));
	await screen.findByRole("checkbox", { name: "upload_file" });

	await takeShot();
});

it("service account convert user", async () => {
	const user = createFakeUser({
		groups: [group],
		id: 9,
		permissions,
		username: "cph_upload",
	});
	mockGetUser(user.id, user);

	await renderRoute("/administration/users/9", { account });
	await userEvent.click(await screen.findByRole("button", { name: "Convert" }));
	await screen.findByRole("alertdialog");

	await takeShot();
});

it("service account keys", async () => {
	await page.viewport(1280, 1300);
	await renderRoute("/administration/service-accounts/7", { account });
	await screen.findByText("Data transfer");

	await takeShot();
});
