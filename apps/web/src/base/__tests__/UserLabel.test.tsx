import { screen } from "@testing-library/react";
import { createFakeUserNested } from "@tests/fake/user";
import { renderWithProviders } from "@tests/setup";
import { describe, expect, it } from "vitest";
import UserLabel from "../UserLabel";

describe("<UserLabel />", () => {
	it("shows a human's username without a service icon", () => {
		renderWithProviders(
			<UserLabel user={createFakeUserNested({ username: "bob" })} />,
		);

		expect(screen.getByText("bob")).toBeInTheDocument();
		expect(
			screen.queryByRole("img", { name: "Service" }),
		).not.toBeInTheDocument();
	});

	it("shows a labelled bot icon for a service principal", () => {
		renderWithProviders(
			<UserLabel
				user={createFakeUserNested({ kind: "service", username: "sync" })}
			/>,
		);

		expect(screen.getByText("sync")).toBeInTheDocument();
		expect(screen.getByRole("img", { name: "Service" })).toBeInTheDocument();
	});

	it("shows the Virtool logo for a system principal", () => {
		renderWithProviders(
			<UserLabel
				user={createFakeUserNested({ kind: "system", username: "virtool" })}
			/>,
		);

		expect(screen.getByText("virtool")).toBeInTheDocument();
		expect(screen.getByTitle("Virtool")).toBeInTheDocument();
	});

	it("shows the unknown principal as an unknown user", () => {
		renderWithProviders(
			<UserLabel
				user={createFakeUserNested({ kind: "unknown", username: "unknown" })}
			/>,
		);

		expect(screen.getByText("Unknown user")).toBeInTheDocument();
		expect(screen.queryByText("unknown")).not.toBeInTheDocument();
	});
});
