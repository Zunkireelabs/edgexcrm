import type { Sequence, SequenceStep } from "../hooks/use-sequences";
import { describeSendWindow } from "./send-window";
import { autoEnrollStageNames } from "./stage-rule-label";

const inOrder = (steps: SequenceStep[]) => [...steps].sort((a, b) => a.step_order - b.step_order);

/** The day each message goes out: the first is Day 1, each later one adds its own delay. */
export function planDays(steps: SequenceStep[]): { day: number; step: SequenceStep }[] {
  let day = 1;
  return inOrder(steps).map((step, i) => {
    if (i > 0) day += step.delay_days;
    return { day, step };
  });
}

export function planLine(plan: Sequence): string {
  const days = planDays(plan.email_sequence_steps);
  const length =
    days.length === 0
      ? "No messages yet."
      : days.length === 1
        ? "1 message."
        : `${days.length} messages over ${days[days.length - 1].day} ${days[days.length - 1].day === 1 ? "day" : "days"}.`;
  const stages = autoEnrollStageNames(plan);
  const starts = stages.length ? `Starts when a lead enters ${stages.join(" or ")}.` : "";
  const sends = plan.send_window ? `Sends ${describeSendWindow(plan.send_window)}.` : "";
  return [length, starts, sends, !starts && !sends ? "You choose who gets it." : ""].filter(Boolean).join(" ");
}

/** "2 people are getting them. 1 replied." A plan that carries on after a reply records none, so say that. */
export function peopleLine(plan: Pick<Sequence, "on_reply">, stats: { gettingNow: number; replied: number }): string {
  const { gettingNow, replied } = stats;
  const getting =
    gettingNow === 0 ? "Nobody is getting them now." : `${gettingNow.toLocaleString("en-US")} ${gettingNow === 1 ? "person is" : "people are"} getting them.`;
  const replies = plan.on_reply === "continue" ? "Replies not counted." : replied === 0 ? "No replies yet." : `${replied.toLocaleString("en-US")} replied.`;
  return `${getting} ${replies}`;
}
