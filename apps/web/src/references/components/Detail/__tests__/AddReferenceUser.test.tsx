import { screen } from "@testing-library/react";
import { createFakeUser } from "@tests/fake/user";
import { mockSearchUsers } from "@tests/server-fn/users";
import { renderWithProviders } from "@tests/setup";
import { describe, expect, it } from "vitest";
import AddReferenceUser from "../AddReferenceUser";

describe("<AddReferenceUser />", () => {
	it("asks the server to leave out current members", async () => {
		const alice = createFakeUser({ username: "alice" });
		const bob = createFakeUser({ username: "bob" });
		const searchUsers = mockSearchUsers([bob]);

		renderWithProviders(
			<AddReferenceUser
				users={[
					{
						id: alice.id,
						lifecycleState: "normal",
						username: alice.username,
						build: false,
						modify: false,
						modifyOtu: false,
						createdAt: new Date(),
					},
				]}
				onHide={() => undefined}
				refId={1}
				show
			/>,
		);

		expect(await screen.findByText("bob")).toBeInTheDocument();
		expect(searchUsers).toHaveBeenCalledWith({
			data: { page: 1, perPage: 25, term: "", excludeIds: [alice.id] },
		});
	});
});
