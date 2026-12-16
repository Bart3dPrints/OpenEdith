import type { ServerEvent } from "@openedith/contracts";

export type EventListener = (event: ServerEvent) => void;

export class EventBus {
  private nextId = 1;
  private listeners = new Map<string, Set<EventListener>>();
  private allListeners = new Set<EventListener>();
  private history: ServerEvent[] = [];

  constructor(private readonly historyLimit = 150) {}

  on(type: string | "*", listener: EventListener): () => void {
    if (type === "*") {
      this.allListeners.add(listener);
      return () => this.allListeners.delete(listener);
    }
    const set = this.listeners.get(type) ?? new Set<EventListener>();
    set.add(listener);
    this.listeners.set(type, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(type);
    };
  }

  emit(type: string, data: Record<string, unknown> = {}): ServerEvent {
    const event: ServerEvent = { id: this.nextId++, type, at: new Date().toISOString(), data };
    this.history.push(event);
    if (this.history.length > this.historyLimit) this.history.shift();
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      try {
        listener(event);
      } catch {
        // A listener must never break the emitting service.
      }
    }
    for (const listener of [...this.allListeners]) {
      try {
        listener(event);
      } catch {
        // Ignore listener failures.
      }
    }
    return event;
  }

  recent(limit = 50): ServerEvent[] {
    return this.history.slice(-limit);
  }
}
