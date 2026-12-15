from django.test import SimpleTestCase

from ai.agent.intent import expense_create_repair_arguments


class FallbackExpenseAmountTests(SimpleTestCase):
    def amount(self, text):
        arguments = expense_create_repair_arguments(
            prompt=f'add expense "Dinner" {text}', context={"trip": {"currency_code": "USD"}},
        )
        return arguments["total_amount"]

    def test_grouped_amounts_keep_their_decimal_part(self):
        for text, expected in [
            ("1,234.56 USD", "1234.56"),
            ("1.234,56 EUR", "1234.56"),
            ("1,234,567.89", "1234567.89"),
            ("1.234.567,8", "1234567.8"),
        ]:
            with self.subTest(text):
                self.assertEqual(self.amount(text), expected)

    def test_existing_forms_are_unchanged(self):
        for text, expected in [
            ("1234.56", "1234.56"),
            ("12,5", "12.5"),
            ("1.234", "1234"),
            ("1,234", "1234"),
            ("150.000 VND", "150000"),
            ("1,234.", "1234"),
        ]:
            with self.subTest(text):
                self.assertEqual(self.amount(text), expected)
