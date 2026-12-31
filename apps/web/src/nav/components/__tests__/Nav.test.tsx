import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockFetchBlogIndex } from "@tests/blogIndex";
import { renderWithRouter } from "@tests/setup";
import type { AdministratorRoleName } from "@virtool/contracts";
import { describe, expect, it } from "vitest";
import Nav from "../Nav";

describe("<Nav />", () => {
	const props: {
		administratorRole: AdministratorRoleName;
		username: string;
	} = {
		administratorRole: "full",
		username: "bob",
	};

	it("should render", async () => {
		await renderWithRouter(<Nav {...props} />);
		expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
			"href",
			"/",
		);
		expect(screen.getByRole("link", { name: "Jobs" })).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Samples" })).toBeInTheDocument();
		expect(
			screen.queryByRole("link", { name: "Runs" }),
		).not.toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "References" }),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "HMMs" })).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "Subtractions" }),
		).toBeInTheDocument();

		await userEvent.click(screen.getByRole("button", { name: "User menu" }));

		expect(
			screen.getByRole("menuitem", { name: "Signed in as bob" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("menuitem", { name: "Account" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("menuitem", { name: "Administration" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("menuitem", { name: "Documentation" }),
		).not.toBeInTheDocument();
		expect(
			screen.getByRole("menuitem", { name: "Sign out" }),
		).toBeInTheDocument();
	});

	it.each([
		"/samples",
		"/samples/files",
		"/runs",
		"/runs/3",
		"/runs/instruments",
	])("should mark only Samples as current at %s", async (path) => {
		await renderWithRouter(<Nav {...props} />, path);

		expect(
			screen
				.getAllByRole("link", { current: "page" })
				.map((link) => link.textContent),
		).toEqual(["Samples"]);
	});

	it("should not mark Samples as current outside its section", async () => {
		await renderWithRouter(<Nav {...props} />, "/refs");

		expect(
			screen
				.getAllByRole("link", { current: "page" })
				.map((link) => link.textContent),
		).toEqual(["References"]);
	});

	it("opens the About dialog when the About button is clicked", async () => {
		await renderWithRouter(<Nav {...props} />);

		await userEvent.click(screen.getByRole("button", { name: "About" }));

		expect(
			screen.getByRole("heading", { name: "About Virtool" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("heading", { name: "Documentation" }),
		).toBeInTheDocument();
		const docLink = screen.getByRole("link", { name: "virtool.ca/docs" });
		expect(docLink).toHaveAttribute("href", "https://www.virtool.ca/docs");
		expect(screen.getByText(__APP_VERSION__)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Changelog" })).toHaveAttribute(
			"href",
			`https://www.virtool.ca/changelog/${__APP_VERSION__}`,
		);
	});

	it("stays usable when the changelog has no posts", async () => {
		mockFetchBlogIndex([]);

		await renderWithRouter(<Nav {...props} />);

		await userEvent.click(screen.getByRole("button", { name: "What's new" }));

		expect(
			await screen.findByText("There are no posts for this version."),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Samples" })).toBeInTheDocument();

		await userEvent.keyboard("{Escape}");
		await userEvent.click(screen.getByRole("button", { name: "User menu" }));

		expect(
			screen.getByRole("menuitem", { name: "Sign out" }),
		).toBeInTheDocument();
	});
});
