import { z } from "zod";
import type { WorkspaceId } from "@inkade/core";
import { InkadeError } from "@inkade/core";
import {
  seedDefaultWorkspace,
  type InkadeDbKernel,
  type SeedMode,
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
  readonly kernel: InkadeDbKernel;
  readonly auth: InkadeAuth;
  readonly defaultWorkspaceId: WorkspaceId;
  readonly localAutoAuth: boolean;
  readonly allowSignup?: boolean | undefined;
  readonly seedMode?: SeedMode | undefined;
}

export class BootstrapService {
  private registrationTail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: BootstrapServiceDeps) {}

  /**
   * Single per-instance mutex shared by owner setup and zero-user public sign-up. Both paths must
   * observe and create the first account atomically, otherwise a concurrent race can create two
   * owners while each request independently sees zero registered users.
   */
  runSerializedRegistration<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.registrationTail.then(fn, fn);
    this.registrationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async checkDbHealth(): Promise<void> {
    await this.deps.kernel.workspaceAuth.hasRegisteredUsers();
  }

  async getStatus(): Promise<BootstrapStatusResult> {
    const [hasUsers, workspace] = await Promise.all([
      this.deps.kernel.workspaceAuth.hasRegisteredUsers(),
      this.deps.kernel.workspaceAuth.getWorkspaceById(this.deps.defaultWorkspaceId),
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

  setupOwner(input: SetupOwnerInput, rawHeaders: Headers): Promise<Response> {
    return this.runSerializedRegistration(() => this.setupOwnerSerialized(input, rawHeaders));
  }

  private async setupOwnerSerialized(
    input: SetupOwnerInput,
    rawHeaders: Headers,
  ): Promise<Response> {
    const hasUsers = await this.deps.kernel.workspaceAuth.hasRegisteredUsers();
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

    const seeded = await this.deps.kernel.withTx(async () => {
      await this.deps.kernel.workspaceAuth.claimWorkspaceOwnerIfUnset(
        this.deps.defaultWorkspaceId,
        payload.user.id,
      );
      return seedDefaultWorkspace(this.deps.kernel, {
        ownerUserId: payload.user.id,
        mode: this.deps.seedMode ?? "full",
      });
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
