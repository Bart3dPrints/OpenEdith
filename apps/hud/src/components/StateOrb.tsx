import type { ConversationState } from "@openedith/contracts";
import { NeuralOrb } from "./NeuralOrb";

interface StateOrbProps {
  state: ConversationState;
  size?: "sm" | "md" | "lg";
  reducedMotion?: boolean;
}

/** Compact wrapper used by startup and pairing screens. */
export function StateOrb({ state, size = "lg", reducedMotion = false }: StateOrbProps) {
  return <NeuralOrb state={state} size={size === "sm" ? "sm" : size === "md" ? "md" : "stage"} reducedMotion={reducedMotion} />;
}
