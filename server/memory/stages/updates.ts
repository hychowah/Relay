import type { MemoryVersion } from "../../../shared/types.ts";
import { localDay, tidy, type Updates } from "./contracts.ts";

/** Which of `versions`, all told or all inferred, stand on `today`. */
function newest(versions: MemoryVersion[], today: string) {
  const dated = ({ appliesFrom = "" }: MemoryVersion) => /^\d{4}-\d{2}-\d{2}$/.test(appliesFrom);
  const from = (version: MemoryVersion) => tidy(version.appliesFrom ?? "");
  const waits = (version: MemoryVersion, day: string) =>
    version.appliesFrom !== undefined && !(dated(version) && version.appliesFrom <= day);
  const values = versions.toSorted((a, b) => a.statedAt.localeCompare(b.statedAt))
    .filter((version, index, sorted) => !sorted.slice(index + 1).some((later) =>
      (later.endsPlans || from(later) === from(version)) && waits(version, localDay(later.statedAt))));
  // The day a value counts from. A date already past when the user named it does not make the statement older.
  const since = (version: MemoryVersion) => {
    const said = localDay(version.statedAt);
    return dated(version) && version.appliesFrom! > said ? version.appliesFrom! : said;
  };
  const now = values.filter((version) => !waits(version, today))
    .reduce<MemoryVersion | undefined>((best, version) => best && since(best) > since(version) ? best : version, undefined);
  return { now, planned: values.filter((version) => waits(version, today)) };
}

export const updates: Updates = {
  /**
   * Which of a memory's values stand on `today`. The user's newest statement
   * does, however late it was saved. A value for later stands beside it as
   * planned until its date comes, or, when it waits for something that is not a
   * date, until the user replaces it or ends the plans. An inferred value counts
   * only while the user has not said what holds now, or in place of no plan.
   */
  standing(versions, today) {
    const told = newest(versions.filter((version) => version.origin !== "inferred"), today);
    if (told.now) return told;
    const inferred = newest(versions.filter((version) => version.origin === "inferred"), today);
    return { now: inferred.now, planned: told.planned.length ? told.planned : inferred.planned };
  },

  rewriteBase(versions, suggestion, today) {
    const told = versions.filter((version) => version.origin !== "inferred");
    const { now, planned } = newest(told, today);
    const base = suggestion.appliesFrom ? [now, ...planned].find((version) =>
      tidy(version?.appliesFrom ?? "") === tidy(suggestion.appliesFrom!)) : now;
    if (!base || base.content === suggestion.content || suggestion.endsPlans || !!base.open !== !!suggestion.open) return;
    const approved = newest([...told, suggestion], today);
    if (approved.now === suggestion || approved.planned.includes(suggestion)) return base;
  },

  /** Only what the user said themselves, at that time or later, does. */
  outlives: (value, at) => value.origin !== "inferred" && value.statedAt >= at,
};
