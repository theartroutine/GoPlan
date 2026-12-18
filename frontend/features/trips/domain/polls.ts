export type TripPoll = {
  id: string;
  question: string;
  closed: boolean;
  total: number;
  my_choice_id: string | null;
  choices: { id: string; label: string; votes: number }[];
};

export type PollSnapshot = {
  can_manage: boolean;
  can_vote: boolean;
  polls: TripPoll[];
};

export type PollDraft = { request_id: string; question: string; choices: string[] };

export function samePoll(a: PollDraft, b: PollDraft) {
  return a.request_id === b.request_id && a.question === b.question && a.choices.join("\n") === b.choices.join("\n");
}

export function pollLeaders(poll: TripPoll) {
  const highest = Math.max(...poll.choices.map((choice) => choice.votes));
  return poll.choices.filter((choice) => highest > 0 && choice.votes === highest);
}
