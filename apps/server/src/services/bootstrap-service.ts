import { z } from "zod";
import type { WorkspaceId } from "@inkade/core";
import { InkadeError } from "@inkade/core";
import {
  seedDefaultWorkspace,
  type SeedMode,
  type SeedRepositories,
  type WorkspaceRepo,
} from "@inkade/db";
import type { InkadeAuth } from "../auth/better-auth.ts";

/**
 * Public, unauthenticated-safe projection of the default workspace. The bootstrap endpoint is
 * reachable before sign-in, so it must never disclose `ownerUserId` (account identifier) or the
 * workspace's internal `slug`/`name`.
 */
export interface BootstrapWorkspaceSummary {
  readonly id: WorkspaceId;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BootstrapStatusResult {
  readonly initialized: boolean;
  readonly hasUsers: boolean;
  readonly allowSignup: boolean;
  readonly authMode: "local-auto" | "better-auth";
  readonly workspace: BootstrapWorkspaceSummary | null;
}

export interface SetupOwnerInput {
  readonly name: string;
  readonly email: string;
  readonly password: string;
}

export interface BootstrapServiceDeps {
  readonly workspaceRepo: WorkspaceRepo;
  readonly seedRepos: SeedRepositories;
  readonly auth: InkadeAuth;
  readonly defaultWorkspaceId: WorkspaceId;
  readonly localAutoAuth: boolean;
  readonly allowSignup?: boolean | undefined;
  readonly seedMode?: SeedMode | undefined;
}

export class BootstrapService {
  constructor(private readonly deps: BootstrapServiceDeps) {}

  async checkDbHealth(): Promise<void> {
    await this.deps.workspaceRepo.hasRegisteredUsers();
  }

  async getStatus(): Promise<BootstrapStatusResult> {
    const [hasUsers, workspace] = await Promise.all([
      this.deps.workspaceRepo.hasRegisteredUsers(),
      this.deps.workspaceRepo.getWorkspaceById(this.deps.defaultWorkspaceId),
    ]);
    return {
      initialized: hasUsers || this.deps.localAutoAuth,
      hasUsers,
      allowSignup: !hasUsers || this.deps.allowSignup === true,
      authMode: this.deps.localAutoAuth ? "local-auto" : "better-auth",
      workspace: workspace
        ? {
            id: workspace.id,
            createdAt: workspace.createdAt,
            updatedAt: workspace.updatedAt,
          }
        : null,
    };
  }

  async setupOwner(input: SetupOwnerInput, rawHeaders: Headers): Promise<Response> {
    const hasUsers = await this.deps.workspaceRepo.hasRegisteredUsers();
    if (hasUsers) {
      throw new InkadeError("CONFLICT", "Workspace owner account is already initialized");
    }

    const authResponse = await this.deps.auth.api.signUpEmail({
      body: {
        name: input.name,
        email: input.email,
        password: input.password,
      },
      headers: rawHeaders,
      asResponse: true,
    });

    if (!authResponse.ok) {
      const errBody = await authResponse.text();
      return new Response(errBody, {
        status: authResponse.status,
        headers: authResponse.headers,
      });
    }

    const payload = z
      .object({
        user: z.object({
          id: z.string().min(1),
          name: z.string(),
          email: z.string(),
        }),
        token: z.string().nullable().optional(),
      })
      .parse(await authResponse.json());

    await this.deps.workspaceRepo.claimWorkspaceOwnerIfUnset(
      this.deps.defaultWorkspaceId,
      payload.user.id,
    );
    const seeded = await seedDefaultWorkspace(this.deps.seedRepos, {
      ownerUserId: payload.user.id,
      mode: this.deps.seedMode ?? "full",
    });

    const headers = new Headers();
    const setCookies = authResponse.headers.getSetCookie?.() ?? [];
    for (const cookie of setCookies) {
      headers.append("set-cookie", cookie);
    }
    if (setCookies.length === 0) {
      const singleCookie = authResponse.headers.get("set-cookie");
      if (singleCookie) headers.set("set-cookie", singleCookie);
    }
    headers.set("content-type", "application/json");

    return new Response(
      JSON.stringify({
        initialized: true,
        user: payload.user,
        workspace: seeded.workspace,
      }),
      { status: 201, headers },
    );
  }
}
