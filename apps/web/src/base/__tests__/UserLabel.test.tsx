import { screen } from "@testing-library/react";
import { createFakeUserNested } from "@tests/fake/user";
import { renderWithProviders } from "@tests/setup";
import { describe, expect, it } from "vitest";
import UserLabel from "../UserLabel";

describe("<UserLabel />", () => {
	it("shows a human's username without a badge", () => {
		renderWithProviders(
			<UserLabel user={createFakeUserNested({ username: "bob" })} />,
		);

		expect(screen.getByText("bob")).toBeInTheDocument();
		expect(screen.queryByText("System")).not.toBeInTheDocument();
		expect(screen.queryByText("Service")).not.toBeInTheDocument();
	});

	it.each([
		["system", "System"],
		["service", "Service"],
	] as const)("badges a %s principal", (kind, badge) => {
		renderWithProviders(
			<UserLabel user={createFakeUserNested({ kind, username: "virtool" })} />,
		);

		expect(screen.getByText("virtool")).toBeInTheDocument();
		expect(screen.getByText(badge)).toBeInTheDocument();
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
