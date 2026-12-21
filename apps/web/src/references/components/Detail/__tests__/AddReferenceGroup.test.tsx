import { screen } from "@testing-library/react";
import { createFakeGroupMinimal } from "@tests/fake/groups";
import { mockFindGroups } from "@tests/server-fn/groups";
import { renderWithProviders } from "@tests/setup";
import { describe, expect, it } from "vitest";
import AddReferenceGroup from "../AddReferenceGroup";

describe("<AddReferenceGroup />", () => {
	it("asks the server to leave out current members", async () => {
		const technicians = createFakeGroupMinimal({ name: "technicians" });
		const findGroups = mockFindGroups([technicians]);

		renderWithProviders(
			<AddReferenceGroup
				groups={[
					{
						id: 7,
						name: "administrators",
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

		expect(await screen.findByText("technicians")).toBeInTheDocument();
		expect(findGroups).toHaveBeenCalledWith({
			data: { page: 1, perPage: 25, term: "", excludeIds: [7] },
		});
	});
});
