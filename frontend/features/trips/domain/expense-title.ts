export const EXPENSE_TITLE_MAX_LENGTH = 120;

export function expenseTitleError(title: string): string | null {
  if (!title) return "Enter an expense name.";
  // HTML maxLength counts UTF-16 units and silently clips pasted emoji.
  if (Array.from(title).length > EXPENSE_TITLE_MAX_LENGTH) {
    return `Use up to ${EXPENSE_TITLE_MAX_LENGTH} characters for the expense name.`;
  }
  return null;
}
