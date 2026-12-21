import { access, readFile, rm, stat, writeFile } from "node:fs/promises";
import { request } from "node:https";
import { dirname, join } from "node:path";
import type { DesiredState } from "../shared/types.ts";
import type { BuildCoordinator } from "./builds.ts";
import type { CommandRunner } from "./command.ts";
import { CONFIG_VERSION, DEV_TOOLS_SERVICE } from "./constants.ts";
import {
	DockerObserver,
	type EnvironmentObservation,
	type RepositoryObservation,
} from "./docker.ts";
import { ensureEnvironmentFiles } from "./files.ts";
import { getRetryDelay } from "./retry.ts";
import type { StateStore } from "./state.ts";

type DesiredEnvironment = ReturnType<
	StateStore["getDesiredEnvironments"]
>[number];

function actionFor(desired: DesiredState): "remove" | "start" | "stop" {
	return desired === "up" ? "start" : desired === "stopped" ? "stop" : "remove";
}

const SUPERSEDED_ERROR =
	"Interrupted because the desired state changed before startup finished";

// No timer of its own: the daemon refresh drives ticks through observe(), so an
// idle repository costs one `docker ps` per refresh.
export class Reconciler {
	private readonly active = new Map<string, Promise<void>>();
	private readonly observer: DockerObserver;
	private readonly removalAttempts = new Map<string, number>();
	private readonly retryAt = new Map<string, number>();
	private readonly restarts = new Set<string>();
	private observed = new Map<string, EnvironmentObservation>();
	private sharedPromise: Promise<void> | undefined;
	private started = false;
	private stopping = false;
	private tickPromise: Promise<void> | undefined;

	constructor(
		private readonly store: StateStore,
		private readonly run: CommandRunner,
		private readonly primaryWorktree: string,
		private readonly publish: () => void,
		private readonly builds: BuildCoordinator,
	) {
		this.observer = new DockerObserver(run);
	}

	start(): void {
		this.started = true;
		void this.runTick();
	}

	async stop(): Promise<void> {
		this.stopping = true;
		await this.tickPromise;
		await Promise.all(this.active.values());
	}

	wake(): void {
		if (this.started) {
			void this.runTick();
		}
	}

	requestRestart(environmentId: string): void {
		this.restarts.add(environmentId);
		this.wake();
	}

	hasActiveWork(): boolean {
		return this.active.size > 0 || this.tickPromise !== undefined;
	}

	private async tick(): Promise<void> {
		if (this.stopping) {
			return;
		}
		for (const environment of this.store.getDesiredEnvironments()) {
			const canRetryRemoval =
				environment.desired === "absent" &&
				Date.now() >= (this.retryAt.get(environment.id) ?? 0);
			if (
				!this.active.has(environment.id) &&
				(!environment.lastError || canRetryRemoval) &&
				!this.isConverged(environment, this.observed.get(environment.id))
			) {
				const promise = this.reconcile(environment)
					.then((changed) => {
						if (changed) {
							this.publish();
						}
					})
					.catch((error) => {
						this.store.setEnvironmentError(
							environment.id,
							error instanceof Error ? error.message : String(error),
						);
						if (environment.desired === "absent") {
							const attempt = this.removalAttempts.get(environment.id) ?? 0;
							this.removalAttempts.set(environment.id, attempt + 1);
							this.retryAt.set(
								environment.id,
								Date.now() + getRetryDelay(attempt),
							);
						}
						this.publish();
					})
					.finally(() => {
						this.active.delete(environment.id);
					});
				this.active.set(environment.id, promise);
			}
		}
	}

	private isConverged(
		environment: DesiredEnvironment,
		observed: EnvironmentObservation | undefined,
	): boolean {
		if (
			!observed ||
			!environment.present ||
			this.restarts.has(environment.id)
		) {
			return false;
		}
		return (
			(environment.desired === "up" && observed.ready) ||
			(environment.desired === "stopped" &&
				["stopped", "missing"].includes(observed.state))
		);
	}

	private async runTick(): Promise<void> {
		if (this.tickPromise || this.stopping) {
			return this.tickPromise;
		}
		this.tickPromise = this.tick();
		try {
			await this.tickPromise;
		} finally {
			this.tickPromise = undefined;
		}
	}

	private async reconcile(environment: DesiredEnvironment): Promise<boolean> {
		// A worktree is marked absent only after a successful Git listing omits it,
		// which covers worktrees deleted without the Worktrunk removal hook.
		if (!environment.present && environment.desired !== "absent") {
			await this.observer.validateProjectOwnership(
				this.environmentProject(environment.id),
				{
					environmentId: environment.id,
					generation: environment.generation,
					repositoryId: this.store.repositoryId,
				},
			);
			this.store.setDesiredByEnvironment(environment.id, "absent");
			environment.desired = "absent";
		}
		const observed = await this.observer.inspectEnvironment(
			this.environmentProject(environment.id),
		);
		this.observed.set(environment.id, observed);
		if (this.isConverged(environment, observed)) {
			return false;
		}
		const files = await ensureEnvironmentFiles(this.store.directory, {
			environmentId: environment.id,
			name: environment.name,
			repositoryId: this.store.repositoryId,
			worktree: environment.path,
		});
		const operationId = this.store.startOperation(
			environment.id,
			actionFor(environment.desired),
		);
		this.publish();
		try {
			let isComplete = true;
			if (environment.desired === "up") {
				if (this.restarts.has(environment.id)) {
					this.store.updateOperation(
						operationId,
						"running",
						"restarting services",
					);
					await this.compose(environment, files.envFile, files.composeFile, [
						"--profile",
						"workflow",
						"stop",
					]);
				}
				isComplete = await this.startEnvironment(
					environment,
					files.envFile,
					files.composeFile,
					operationId,
				);
			} else if (environment.desired === "stopped") {
				await this.compose(environment, files.envFile, files.composeFile, [
					"--profile",
					"workflow",
					"stop",
				]);
			} else {
				await this.removeEnvironment(
					environment,
					files.envFile,
					files.composeFile,
					operationId,
				);
			}
			if (!isComplete) {
				// No environment error: that would block the reconcile that the new
				// desired state needs.
				this.store.failOperation(operationId, SUPERSEDED_ERROR);
				return true;
			}
			this.store.updateOperation(operationId, "succeeded", "complete");
			this.store.setEnvironmentError(environment.id, null);
			this.removalAttempts.delete(environment.id);
			this.retryAt.delete(environment.id);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.store.failOperation(operationId, message);
			this.store.setEnvironmentError(environment.id, message);
			if (environment.desired === "absent") {
				const attempt = this.removalAttempts.get(environment.id) ?? 0;
				this.removalAttempts.set(environment.id, attempt + 1);
				this.retryAt.set(environment.id, Date.now() + getRetryDelay(attempt));
			}
		} finally {
			this.restarts.delete(environment.id);
		}
		return true;
	}

	private async checkConfigVersion(worktree: string): Promise<void> {
		const value = Number(
			(await readFile(join(worktree, "dev/version"), "utf8")).trim(),
		);
		if (value !== CONFIG_VERSION) {
			throw new Error(
				`Worktree development config version ${value} is incompatible with daemon version ${CONFIG_VERSION}`,
			);
		}
	}

	async ensureShared(): Promise<void> {
		if (this.sharedPromise) {
			return this.sharedPromise;
		}
		this.sharedPromise = this.provisionShared();
		try {
			await this.sharedPromise;
		} finally {
			this.sharedPromise = undefined;
		}
	}

	private async provisionShared(): Promise<void> {
		const project = this.sharedProject();
		const file = join(this.primaryWorktree, "dev/shared.compose.yaml");
		const initialized = this.store.getMeta("shared_initialized") === "true";
		if (initialized) {
			for (const volume of ["postgres", "azurite", "caddy-data"]) {
				try {
					await this.run("docker", [
						"volume",
						"inspect",
						`virtool-dev-${this.store.repositoryId}-${volume}`,
					]);
				} catch {
					throw new Error(
						`Shared ${volume} storage is missing; use the confirmed shared reset action`,
					);
				}
			}
		}
		await this.run(
			"docker",
			[
				"compose",
				"--project-name",
				project,
				"--file",
				file,
				"up",
				"--detach",
				"--wait",
				"--wait-timeout",
				"60",
			],
			{ cwd: this.primaryWorktree, env: this.sharedEnvironment() },
		);
		for (let attempt = 0; attempt < 20; attempt += 1) {
			try {
				await this.run(
					"docker",
					[
						"compose",
						"--project-name",
						project,
						"--file",
						file,
						"cp",
						"caddy:/data/caddy/pki/authorities/local/root.crt",
						join(this.store.directory, "root.crt"),
					],
					{ cwd: this.primaryWorktree, env: this.sharedEnvironment() },
				);
				break;
			} catch {
				if (attempt === 19) {
					throw new Error(
						"Shared HTTPS gateway did not publish its CA certificate",
					);
				}
				await new Promise((resolve) => setTimeout(resolve, 250));
			}
		}
		this.store.setMeta("shared_initialized", "true");
	}

	/** Returns false when the desired state changes before startup finishes. */
	private async startEnvironment(
		environment: DesiredEnvironment,
		envFile: string,
		composeFile: string,
		operationId: number,
	): Promise<boolean> {
		this.store.updateOperation(
			operationId,
			"running",
			"checking configuration",
		);
		await this.checkConfigVersion(environment.path);
		if (!this.isStillDesired(environment.id, "up")) {
			return false;
		}
		this.store.updateOperation(
			operationId,
			"running",
			"starting shared infrastructure",
		);
		await this.ensureShared();
		if (!this.isStillDesired(environment.id, "up")) {
			return false;
		}
		this.store.updateOperation(
			operationId,
			"running",
			"rendering configuration",
		);
		const source = join(environment.path, "dev/compose.yaml");
		const rendered = await this.run(
			"docker",
			[
				"compose",
				"--env-file",
				envFile,
				"--project-name",
				this.environmentProject(environment.id),
				"--file",
				source,
				"--profile",
				"workflow",
				"config",
			],
			{ cwd: environment.path },
		);
		await writeFile(composeFile, rendered.stdout);
		// Worktrees from before dev-tools existed have no service to run.
		const credentials = environment.createDefaultAdministrator
			? this.store.getDefaultAdministratorCredentials()
			: null;
		const administrator =
			credentials &&
			(await this.listServices(envFile, composeFile, environment)).includes(
				DEV_TOOLS_SERVICE,
			)
				? credentials
				: null;
		this.store.updateOperation(
			operationId,
			"running",
			"initializing database and storage",
		);
		const worktreeOwner = await stat(environment.path);
		await rm(join(dirname(composeFile), "postgres-url"), { force: true });
		await this.compose(environment, envFile, composeFile, [
			"run",
			"--rm",
			"--user",
			`${worktreeOwner.uid}:${worktreeOwner.gid}`,
			"database-init",
		]);
		await this.compose(environment, envFile, composeFile, [
			"run",
			"--rm",
			"storage-init",
		]);
		if (!this.isStillDesired(environment.id, "up")) {
			return false;
		}
		this.store.updateOperation(operationId, "running", "building core image");
		await this.builds.run("core", () =>
			this.compose(environment, envFile, composeFile, [
				"build",
				"migration",
				"jobs-api",
				"tasks",
				"web",
				...(administrator ? [DEV_TOOLS_SERVICE] : []),
			]),
		);
		if (!this.isStillDesired(environment.id, "up")) {
			return false;
		}
		this.store.updateOperation(operationId, "running", "running migrations");
		await this.compose(environment, envFile, composeFile, [
			"run",
			"--rm",
			"migration",
		]);
		if (!this.isStillDesired(environment.id, "up")) {
			return false;
		}
		if (administrator) {
			this.store.updateOperation(
				operationId,
				"running",
				"creating default administrator",
			);
			// The default administrator password is a dummy for local development,
			// not a secret. Passing it in argv, where command errors and the dev UI
			// can show it, is intentional.
			await this.compose(environment, envFile, composeFile, [
				"run",
				"--rm",
				DEV_TOOLS_SERVICE,
				"create",
				"administrator",
				`--username=${administrator.username}`,
				`--email=${administrator.email}`,
				`--password=${administrator.password}`,
			]);
			if (!this.isStillDesired(environment.id, "up")) {
				return false;
			}
		}
		this.store.updateOperation(operationId, "running", "starting services");
		await this.compose(environment, envFile, composeFile, [
			"up",
			"--detach",
			"jobs-api",
			"tasks",
			"web",
		]);
		this.store.updateOperation(
			operationId,
			"running",
			"checking HTTPS readiness",
		);
		await this.checkReadiness(environment.name);
		return true;
	}

	private isStillDesired(
		environmentId: string,
		desired: DesiredState,
	): boolean {
		return this.store.getDesiredByEnvironment(environmentId) === desired;
	}

	private async checkReadiness(name: string): Promise<void> {
		const ca = await readFile(join(this.store.directory, "root.crt"));
		for (let attempt = 0; attempt < 60; attempt += 1) {
			const ready = await new Promise<boolean>((resolve) => {
				const check = request(
					{
						ca,
						headers: { host: `${name}.localhost:9443` },
						hostname: "127.0.0.1",
						method: "GET",
						path: "/health/ready",
						port: 9443,
						servername: `${name}.localhost`,
						timeout: 1_000,
					},
					(response) => {
						response.resume();
						resolve(response.statusCode === 200);
					},
				);
				check.once("error", () => resolve(false));
				check.once("timeout", () => {
					check.destroy();
					resolve(false);
				});
				check.end();
			});
			if (ready) {
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
		throw new Error(`Environment ${name} did not become ready over HTTPS`);
	}

	private async removeEnvironment(
		environment: DesiredEnvironment,
		envFile: string,
		composeFile: string,
		operationId: number,
	): Promise<void> {
		try {
			await access(composeFile);
		} catch {
			await rm(join(this.store.directory, "environments", environment.id), {
				force: true,
				recursive: true,
			});
			this.store.deleteEnvironment(environment.id);
			return;
		}
		await this.observer.validateProjectOwnership(
			this.environmentProject(environment.id),
			{
				environmentId: environment.id,
				generation: environment.generation,
				repositoryId: this.store.repositoryId,
			},
		);
		this.store.updateOperation(operationId, "running", "stopping writers");
		await this.compose(environment, envFile, composeFile, [
			"--profile",
			"workflow",
			"stop",
		]);
		this.store.updateOperation(
			operationId,
			"running",
			"deleting database and blobs",
		);
		// The rendered compose file comes from whichever branch last started the
		// environment, so cleanup runs from the daemon's own definitions instead.
		const cleanupFile = join(this.primaryWorktree, "dev/cleanup.compose.yaml");
		const cleanup = await Promise.allSettled([
			this.compose(environment, envFile, cleanupFile, [
				"run",
				"--rm",
				"cleanup-database",
			]),
			this.compose(environment, envFile, cleanupFile, [
				"run",
				"--rm",
				"cleanup-storage",
			]),
		]);
		const failure = cleanup.find((result) => result.status === "rejected");
		if (failure?.status === "rejected") {
			throw failure.reason;
		}
		this.store.updateOperation(
			operationId,
			"running",
			"deleting Docker resources",
		);
		await this.compose(environment, envFile, composeFile, [
			"--profile",
			"workflow",
			"down",
			"--volumes",
			"--remove-orphans",
		]);
		await rm(join(this.store.directory, "environments", environment.id), {
			force: true,
			recursive: true,
		});
		this.store.deleteEnvironment(environment.id);
	}

	private async compose(
		environment: DesiredEnvironment,
		envFile: string,
		composeFile: string,
		args: string[],
	): Promise<void> {
		await this.run(
			"docker",
			[
				"compose",
				"--env-file",
				envFile,
				"--project-name",
				this.environmentProject(environment.id),
				"--file",
				composeFile,
				...args,
			],
			{ cwd: this.primaryWorktree },
		);
	}

	private async listServices(
		envFile: string,
		composeFile: string,
		environment: DesiredEnvironment,
	): Promise<string[]> {
		const { stdout } = await this.run(
			"docker",
			[
				"compose",
				"--env-file",
				envFile,
				"--project-name",
				this.environmentProject(environment.id),
				"--file",
				composeFile,
				"config",
				"--services",
			],
			{ cwd: this.primaryWorktree },
		);
		return stdout.split("\n").filter(Boolean);
	}

	private sharedEnvironment(): NodeJS.ProcessEnv {
		return {
			...process.env,
			VT_DEV_REPOSITORY_ID: this.store.repositoryId,
			VT_DEV_STATE_DIR: this.store.directory,
		};
	}

	private sharedProject(): string {
		return `virtool-dev-${this.store.repositoryId.slice(0, 8)}-shared`;
	}

	private environmentProject(environmentId: string): string {
		return `virtool-dev-${this.store.repositoryId.slice(0, 8)}-${environmentId.slice(0, 8)}`;
	}

	async observe(includeStorage: boolean): Promise<{
		environments: Map<string, EnvironmentObservation>;
		shared: RepositoryObservation["shared"];
	}> {
		const observation = await this.observer.observeRepository(
			this.store.repositoryId,
			this.sharedProject(),
			includeStorage,
		);
		const environments = new Map<string, EnvironmentObservation>();
		for (const environment of this.store.getDesiredEnvironments()) {
			environments.set(
				environment.id,
				observation.error
					? { ready: false, services: {}, state: "missing" }
					: (observation.environments.get(
							this.environmentProject(environment.id),
						) ?? { ready: false, services: {}, state: "stopped" }),
			);
		}
		this.observed = environments;
		this.wake();
		return { environments, shared: observation.shared };
	}

	async resetShared(): Promise<void> {
		await this.run(
			"docker",
			[
				"compose",
				"--project-name",
				this.sharedProject(),
				"--file",
				join(this.primaryWorktree, "dev/shared.compose.yaml"),
				"down",
				"--volumes",
			],
			{ cwd: this.primaryWorktree, env: this.sharedEnvironment() },
		);
		this.store.setMeta("shared_initialized", "false");
	}
}
