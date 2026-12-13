/**
 * The words of a Studio instance name, lower case: split on anything that is not a letter or
 * digit, at camelCase boundaries and between letters and digits (`VanBay_Tickets2` gives van,
 * bay, tickets, 2).
 */
export const nameWords = (name: string) =>
  name
    .replace(
      /(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu,
      " ",
    )
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);

/** Whether `name` holds the words of `phrase` as whole words, in order: `van` is in `VanBay`, not `Savanna`. */
export const nameHasWords = (name: string, phrase: string) => {
  const words = nameWords(name);
  const wanted = nameWords(phrase);
  if (wanted.length === 0) return false;
  for (let start = 0; start + wanted.length <= words.length; start++) {
    if (wanted.every((word, i) => words[start + i] === word)) return true;
  }
  return false;
};
