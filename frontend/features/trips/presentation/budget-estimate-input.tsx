"use client";

import {
  formatBudgetInputValue,
  isZeroDecimalTripCurrency,
  normalizeBudgetInput,
} from "@/features/trips/domain/money";
import { Input } from "@/shared/ui/input";

type Props = {
  id: string;
  value: string;
  currencyCode: string;
  onChange: (value: string) => void;
};

export function BudgetEstimateInput({ id, value, currencyCode, onChange }: Props) {
  const wholeNumbersOnly = isZeroDecimalTripCurrency(currencyCode);
  const displayValue = formatBudgetInputValue(value, currencyCode);

  return (
    <Input
      id={id}
      type="text"
      inputMode={wholeNumbersOnly ? "numeric" : "decimal"}
      min="0"
      value={displayValue}
      onChange={(event) => {
        onChange(normalizeBudgetInput(event.target.value, currencyCode));
      }}
      placeholder={wholeNumbersOnly ? "e.g. 500" : "e.g. 500.00"}
    />
  );
}
