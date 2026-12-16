import type { ToolDescriptor } from "@openedith/contracts";
import { currentPlatform } from "./platform";
import type { ToolDefinition } from "./types";

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition<any>>();

  register<S extends import("zod").ZodType>(definition: ToolDefinition<S>): void {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(definition.id)) {
      throw new Error(`Invalid tool id: ${definition.id}. Use snake_case names valid for function calling.`);
    }
    if (this.tools.has(definition.id)) throw new Error(`Tool already registered: ${definition.id}`);
    this.tools.set(definition.id, definition as ToolDefinition<any>);
  }

  get(id: string): ToolDefinition<any> | undefined {
    return this.tools.get(id);
  }

  has(id: string): boolean {
    return this.tools.has(id);
  }

  all(): ToolDefinition<any>[] {
    return [...this.tools.values()];
  }

  descriptor(tool: ToolDefinition<any>): ToolDescriptor {
    return {
      id: tool.id,
      title: tool.title,
      description: tool.description,
      risk: tool.risk,
      parameters: tool.parameters,
      platforms: tool.platforms,
      timeoutMs: tool.timeoutMs,
      requiresApproval: tool.risk === "high" || tool.requiresApproval === true,
    };
  }

  descriptors(): ToolDescriptor[] {
    return this.all()
      .map((tool) => this.descriptor(tool))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  availableFor(platform = currentPlatform(), filter?: (tool: ToolDefinition<any>) => boolean): ToolDefinition<any>[] {
    return this.all().filter((tool) => {
      const platformOk = tool.platforms.includes("all") || tool.platforms.includes(platform as "darwin" | "win32" | "linux");
      return platformOk && (filter ? filter(tool) : true);
    });
  }
}
