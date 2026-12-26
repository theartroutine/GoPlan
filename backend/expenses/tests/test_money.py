from __future__ import annotations

from decimal import Decimal
from random import Random

from django.test import SimpleTestCase

from expenses.services import (
    ExpenseServiceError,
    MAX_OPTIMAL_SETTLEMENT_PARTICIPANTS,
    build_settlement_transfers,
    split_amount_evenly,
)


class MoneyHelperTests(SimpleTestCase):
    def test_split_amount_evenly_distributes_vnd_remainder_deterministically(self):
        shares = split_amount_evenly(
            Decimal("1000000"),
            ["a", "b", "c"],
            currency_code="VND",
        )

        self.assertEqual(
            shares,
            [Decimal("333334"), Decimal("333333"), Decimal("333333")],
        )

    def test_split_amount_evenly_distributes_two_decimal_currency_remainder(self):
        shares = split_amount_evenly(
            Decimal("10.00"),
            ["a", "b", "c"],
            currency_code="USD",
        )

        self.assertEqual(
            shares,
            [Decimal("3.34"), Decimal("3.33"), Decimal("3.33")],
        )

    def test_build_settlement_transfers_nets_debtors_to_creditors(self):
        balances = {
            "A": Decimal("-300000"),
            "B": Decimal("0"),
            "C": Decimal("300000"),
            "D": Decimal("100000"),
            "E": Decimal("-100000"),
        }

        transfers = build_settlement_transfers(balances)

        self.assertEqual(
            transfers,
            [
                {"payer": "A", "recipient": "C", "amount": Decimal("300000")},
                {"payer": "E", "recipient": "D", "amount": Decimal("100000")},
            ],
        )

    def test_build_settlement_transfers_uses_minimal_exact_match_groups(self):
        balances = {
            "A": Decimal("-3"),
            "B": Decimal("-2"),
            "C": Decimal("2"),
            "D": Decimal("3"),
        }

        transfers = build_settlement_transfers(balances)

        self.assertEqual(
            transfers,
            [
                {"payer": "A", "recipient": "D", "amount": Decimal("3")},
                {"payer": "B", "recipient": "C", "amount": Decimal("2")},
            ],
        )

    def test_build_settlement_transfers_rejects_unbalanced_balances(self):
        with self.assertRaisesMessage(
            ExpenseServiceError,
            "Settlement balances must net to zero.",
        ):
            build_settlement_transfers(
                {
                    "A": Decimal("-100"),
                    "B": Decimal("70"),
                }
            )

    def test_build_settlement_transfers_returns_empty_for_all_zero_balances(self):
        transfers = build_settlement_transfers(
            {
                "A": Decimal("0"),
                "B": Decimal("0"),
            }
        )

        self.assertEqual(transfers, [])

    def test_ties_prefer_the_first_group_by_user_id_even_over_a_pair(self):
        balances = dict(zip("ABCDE", map(Decimal, [-1, -2, 3, 1, -1])))

        self.assertEqual(
            build_settlement_transfers(dict(reversed(balances.items()))),
            [
                {"payer": "A", "recipient": "C", "amount": Decimal("1")},
                {"payer": "B", "recipient": "C", "amount": Decimal("2")},
                {"payer": "E", "recipient": "D", "amount": Decimal("1")},
            ],
        )

    def test_two_debtors_keep_the_earliest_recipient_on_equal_subset_sums(self):
        amounts = ["0.01", "-0.05", "0.02", "-0.02", "0.02", "0.02"]
        balances = dict(zip("ABCDEF", map(Decimal, amounts)))

        # B can pay any two of C, E and F. The first group is ABCE.
        self.assertEqual(
            build_settlement_transfers(dict(reversed(balances.items()))),
            [
                {"payer": "B", "recipient": "A", "amount": Decimal("0.01")},
                {"payer": "B", "recipient": "C", "amount": Decimal("0.02")},
                {"payer": "B", "recipient": "E", "amount": Decimal("0.02")},
                {"payer": "D", "recipient": "F", "amount": Decimal("0.02")},
            ],
        )

    def test_two_creditors_without_a_proper_split_share_a_debtor(self):
        balances = dict(zip("ABCDE", map(Decimal, [-2, -2, -2, 3, 3])))

        self.assertEqual(
            build_settlement_transfers(balances),
            [
                {"payer": "A", "recipient": "D", "amount": Decimal("2")},
                {"payer": "B", "recipient": "D", "amount": Decimal("1")},
                {"payer": "B", "recipient": "E", "amount": Decimal("1")},
                {"payer": "C", "recipient": "E", "amount": Decimal("2")},
            ],
        )

    def test_unique_split_keeps_the_last_cent_of_an_aggregate_above_the_transfer_limit(self):
        # Only ADG and BCEF balance independently. A owes one cent more
        # than a transfer can hold, but each payment fits exactly.
        amounts = ["-1000000000000", "-0.12", "0.04", "999999999999.99", "-0.08", "0.16", "0.01"]
        balances = dict(zip("ABCDEFG", map(Decimal, amounts)))

        self.assertEqual(
            build_settlement_transfers(balances),
            [
                {"payer": "A", "recipient": "D", "amount": Decimal("999999999999.99")},
                {"payer": "A", "recipient": "G", "amount": Decimal("0.01")},
                {"payer": "B", "recipient": "C", "amount": Decimal("0.04")},
                {"payer": "B", "recipient": "F", "amount": Decimal("0.08")},
                {"payer": "E", "recipient": "F", "amount": Decimal("0.08")},
            ],
        )

    def test_small_decimal_plans_match_exhaustive_minimum(self):
        def minimum_moves(amounts):
            if not amounts:
                return 0
            # Settle the first balance against each possible opposite sign.
            best = len(amounts)
            for i, other in enumerate(amounts[1:], 1):
                if amounts[0] * other < 0:
                    rest = amounts[1:i] + amounts[i + 1:]
                    if amounts[0] + other:
                        rest.append(amounts[0] + other)
                    best = min(best, 1 + minimum_moves(rest))
            return best

        rng = Random(77)
        for size in range(2, 9):
            for _ in range(10):
                amounts = [rng.randint(-9, 9) for _ in range(size - 1)]
                amounts.append(-sum(amounts))
                balances = {str(i): Decimal(value) / 100 for i, value in enumerate(amounts)}
                with self.subTest(amounts=amounts):
                    transfers = build_settlement_transfers(balances)
                    self.assertEqual(len(transfers), minimum_moves([v for v in amounts if v]))
                    reversed_balances = dict(reversed(balances.items()))
                    self.assertEqual(transfers, build_settlement_transfers(reversed_balances))
                    remaining = balances.copy()
                    for row in transfers:
                        self.assertIsInstance(row["amount"], Decimal)
                        self.assertGreater(row["amount"], 0)
                        remaining[row["payer"]] += row["amount"]
                        remaining[row["recipient"]] -= row["amount"]
                    self.assertFalse(any(remaining.values()))

    def test_exact_limit_excludes_zero_balances_and_optimizes_non_pair_groups(self):
        amounts = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5, -15, -8, -6, -4, -2, 0]
        balances = {f"user-{i:02}": Decimal(value) for i, value in enumerate(amounts)}

        # Each debtor can fund a separate group. Preserve ID order among
        # optimal plans even when an earlier first group leaves fewer groups.
        transfers = build_settlement_transfers(balances)
        groups = [
            (12, [0, 1, 2, 6]),
            (15, [3]),
            (13, [4, 5]),
            (14, [7]),
            (11, [8, 9, 10]),
        ]
        self.assertEqual(
            [(row["payer"], row["recipient"]) for row in transfers],
            [
                (f"user-{payer:02}", f"user-{recipient:02}")
                for payer, recipients in groups
                for recipient in recipients
            ],
        )

    def test_large_group_keeps_greedy_split_when_a_pair_would_overflow(self):
        half = 500_000_000_000
        amounts = [2 * half, half, half] + [1] * 6 + [-half, -half, -2 * half] + [-1] * 6
        balances = {f"user-{i:02}": Decimal(value) for i, value in enumerate(amounts)}

        transfers = build_settlement_transfers(balances)

        self.assertEqual(max(row["amount"] for row in transfers), Decimal(half))
        self.assertEqual(len(transfers), 10)

    def test_build_settlement_transfers_falls_back_for_more_than_safe_optimization_cap(self):
        balances = {
            **{
                f"debtor-{index}": Decimal("-1")
                for index in range(MAX_OPTIMAL_SETTLEMENT_PARTICIPANTS // 2 + 1)
            },
            **{
                f"creditor-{index}": Decimal("1")
                for index in range(MAX_OPTIMAL_SETTLEMENT_PARTICIPANTS // 2 - 1)
            },
            "large-creditor": Decimal("2"),
        }

        transfers = build_settlement_transfers(balances)

        settled_balances = balances.copy()
        for transfer in transfers:
            self.assertGreater(transfer["amount"], Decimal("0"))
            self.assertLess(balances[transfer["payer"]], Decimal("0"))
            self.assertGreater(balances[transfer["recipient"]], Decimal("0"))
            settled_balances[transfer["payer"]] += transfer["amount"]
            settled_balances[transfer["recipient"]] -= transfer["amount"]

        self.assertGreater(len(transfers), 0)
        self.assertTrue(all(balance == 0 for balance in settled_balances.values()))

    def test_build_settlement_transfers_allows_safe_optimization_cap_boundary(self):
        balances = {
            **{
                f"debtor-{index}": Decimal("-1")
                for index in range(MAX_OPTIMAL_SETTLEMENT_PARTICIPANTS // 2)
            },
            **{
                f"creditor-{index}": Decimal("1")
                for index in range(MAX_OPTIMAL_SETTLEMENT_PARTICIPANTS // 2)
            },
        }

        transfers = build_settlement_transfers(balances)

        self.assertEqual(len(transfers), MAX_OPTIMAL_SETTLEMENT_PARTICIPANTS // 2)
        self.assertEqual(
            sum(transfer["amount"] for transfer in transfers),
            Decimal(MAX_OPTIMAL_SETTLEMENT_PARTICIPANTS // 2),
        )
