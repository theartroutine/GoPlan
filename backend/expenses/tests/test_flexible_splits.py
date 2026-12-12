from decimal import Decimal
from uuid import uuid4

from rest_framework.test import APITestCase

from expenses.models import Expense
from expenses.services import finalize_settlement, set_contribution
from expenses.tests.test_participant_selection import make_group
from expenses.tests.test_proposals import ProposalFixtures
from trips.models import TripMember, TripRole
from trips.services import leave_trip


def split(mode, ids, values):
    return {
        "split_mode": mode,
        "split_values": [
            {"user_id": uid, "value": value}
            for uid, value in zip(ids, values, strict=True)
        ],
    }


class FlexibleSplitTests(APITestCase):
    def setUp(self):
        self.trip, self.users = make_group(4)
        self.captain, self.payer, self.third, self.other = self.users
        self.ids = [str(user.pk) for user in self.users[:3]]
        self.url = f"/api/trips/{self.trip.pk}/expenses"
        self.client.force_authenticate(self.captain)

    def post(self, **data):
        return self.client.post(self.url, {
            "title": "Cab", "total_amount": "101", "participant_ids": self.ids[::-1], **data,
        }, format="json")

    def create(self, **fields):
        response = self.post(**fields)
        self.assertEqual(response.status_code, 201, response.data)
        self.detail_url = f"{self.url}/{response.data['id']}"
        return self.client.get(self.detail_url).json()

    def edit(self, **data):
        return self.client.patch(self.detail_url, data, format="json")

    def test_percentage_floors_then_ranks_remainders_in_snapshot_order(self):
        detail = self.create(**split("PERCENTAGE", self.ids[::-1], ["37.50", "37.5", "25"]))
        self.assertEqual([p["share_amount"] for p in detail["participants"]], ["25", "38", "38"])
        self.assertEqual([p["percentage"] for p in detail["participants"]], ["25", "37.5", "37.5"])
        self.assertEqual(detail["split_mode"], "PERCENTAGE")
        self.assertEqual(self.client.get(self.url).json()["expenses"][0]["updated_at"], detail["updated_at"])
        leave_trip(self.trip.pk, self.third)
        changed = self.edit(total_amount="1").json()
        self.assertEqual([p["share_amount"] for p in changed["participants"]], ["0", "1", "0"])
        self.assertEqual(changed["split_mode"], "PERCENTAGE")
        self.assertEqual(self.edit(participant_ids=self.ids[:2]).status_code, 409)
        self.assertEqual(self.edit(title="Van").data["participants"], changed["participants"])

    def test_fixed_shares_require_rebalancing_and_preserve_contributions_and_history(self):
        self.trip.currency_code = "USD"
        self.trip.save()
        detail = self.create(total_amount="10.01", **split("AMOUNT", self.ids, ["0", "2.09", "7.92"]))
        expense = Expense.objects.get()
        self.assertEqual([p["share_amount"] for p in detail["participants"]], ["0.00", "2.09", "7.92"])
        set_contribution(trip_id=self.trip.id, actor=self.captain, expense_id=expense.id,
                         target_user_id=self.payer.id, amount=Decimal("10.01"))
        self.assertEqual(self.edit(expected_updated_at=detail["updated_at"], split_mode="EQUAL").status_code, 409)
        detail = self.client.get(self.detail_url).json()
        self.assertEqual(self.edit(total_amount="11.00").status_code, 409)
        self.assertEqual(self.edit(participant_ids=self.ids[::2], expected_updated_at=detail["updated_at"],
                                   **split("AMOUNT", self.ids[::2], ["1", "9.01"])).status_code, 409)
        updated = self.edit(expected_updated_at=detail["updated_at"],
                            **split("AMOUNT", self.ids, ["1.00", "1.09", "7.92"])).json()
        self.assertEqual(updated["participants"][1]["contributed_amount"], "10.01")
        self.assertNotEqual(updated["updated_at"], detail["updated_at"])
        self.assertEqual(self.edit(expected_updated_at=detail["updated_at"], split_mode="EQUAL").status_code, 409)
        self.assertEqual(self.edit(split_mode="EQUAL").status_code, 400)
        self.assertEqual(expense.ledger_entries.first().payload["previous_split"]["mode"], "AMOUNT")
        self.assertEqual(expense.ledger_entries.first().payload["split"]["shares"][0]["amount"], "1.00")
        settlement = finalize_settlement(trip_id=self.trip.pk, actor=self.captain)
        self.assertCountEqual(list(settlement.transfers.values_list("payer_id", "recipient_id", "amount")), [
            (self.captain.pk, self.payer.pk, Decimal("1.00")),
            (self.third.pk, self.payer.pk, Decimal("7.92")),
        ])
        self.assertEqual(self.edit(expected_updated_at=updated["updated_at"], split_mode="EQUAL").status_code, 409)

    def test_replacement_is_explicit_and_versioned_even_when_rounded_shares_match(self):
        detail = self.create(total_amount="1")
        self.assertEqual(detail["split_mode"], "EQUAL")
        new = self.edit(expected_updated_at=detail["updated_at"],
                        **split("PERCENTAGE", self.ids, ["99.99", "0", "0.01"])).json()
        self.assertEqual(new["split_mode"], "PERCENTAGE")
        self.assertNotEqual(new["updated_at"], detail["updated_at"])
        self.assertEqual(self.edit(expected_updated_at=detail["updated_at"], title="Stale").status_code, 409)
        self.assertEqual(self.edit(expected_updated_at=new["updated_at"], split_mode="EQUAL").data["split_mode"], "EQUAL")
        self.assertEqual([p["share_amount"] for p in self.edit(total_amount="6").data["participants"]], ["2"] * 3)

    def test_rejoin_during_entry_cannot_move_the_previewed_rounding_unit(self):
        fields = split("PERCENTAGE", self.ids, ["0", "50", "50"])
        leave_trip(self.trip.pk, self.payer)
        TripMember.objects.create(trip=self.trip, user=self.payer, role=TripRole.MEMBER)
        stale = self.post(participant_ids=self.ids, check_participant_order=True, **fields)
        self.assertEqual(stale.status_code, 409)
        self.assertFalse(Expense.objects.exists())
        fresh = self.create(participant_ids=self.ids, **fields)
        self.assertEqual([p["share_amount"] for p in fresh["participants"]], ["0", "51", "50"])
        self.assertEqual(fresh["participants"][1]["user_id"], str(self.third.id))

    def test_invalid_input_never_falls_back_to_equal(self):
        valid = split("AMOUNT", self.ids, ["101", "0", "0"])
        for fields in [
            {"split_mode": "OTHER"}, {"split_mode": "AMOUNT"}, {"split_mode": "PERCENTAGE"},
            {"split_values": valid["split_values"]}, {**valid, "split_mode": "EQUAL"},
            split("AMOUNT", self.ids[:2], ["101", "0"]),
            split("AMOUNT", [*self.ids[:2], self.ids[0]], ["101", "0", "0"]),
            split("AMOUNT", [*self.ids[:2], str(self.other.id)], ["101", "0", "0"]),
            split("AMOUNT", self.ids, ["0.01", "0.99", "100"]),
            split("AMOUNT", self.ids, ["-1", "0", "102"]),
            split("AMOUNT", self.ids, ["0", "0", "100"]),
            split("PERCENTAGE", self.ids, ["-10", "0", "110"]),
            split("PERCENTAGE", self.ids, ["0.001", "0", "99.999"]),
            split("PERCENTAGE", self.ids, ["NaN", "0", "100"]),
            split("PERCENTAGE", self.ids, ["0", "0", "1e2"]),
            split("PERCENTAGE", self.ids, ["0", "0", 100.0]),
            split("PERCENTAGE", self.ids, ["0", "0", "99.99"]),
            split("PERCENTAGE", self.ids, ["0", "0", "100.01"]),
            {**valid, "collector_id": str(self.other.pk)},
        ]:
            with self.subTest(fields=fields):
                self.assertEqual(self.post(**fields).status_code, 400)
        self.assertEqual(self.post(currency_code="USD", **valid).status_code, 409)
        self.client.force_authenticate(self.payer)
        self.assertEqual(self.post(**valid).status_code, 403)
        self.assertFalse(Expense.objects.exists())


class FlexibleProposalTests(ProposalFixtures, APITestCase):
    def test_approval_uses_the_reviewed_intent_and_exactly_one_payment(self):
        ids = self.payload["participant_ids"]
        for mode, values in [("AMOUNT", ["0", "10000", "90000"]), ("PERCENTAGE", ["0", "10", "90"])]:
            fields = split(mode, ids, values)
            request = str(uuid4())
            proposal = self.submit(request_id=request, **fields).json()
            self.assertEqual(self.submit(request_id=request, **fields).json(), proposal)
            self.assertEqual(self.submit(request_id=request, **split(mode, ids, values[::-1])).status_code, 409)
            self.assertEqual([p["share_amount"] for p in proposal["participants"]], ["90000", "10000", "0"])
            approved = self.decide(proposal["id"])
            self.assertEqual(approved.status_code, 200)
            expense = Expense.objects.get(pk=approved.data["expense_id"])
            self.assertEqual(expense.split_mode, mode)
            self.assertEqual(list(expense.participants.values_list("share_amount", flat=True)), [90000, 10000, 0])
            payment = expense.contributions.get()
            self.assertEqual((payment.user_id, payment.amount), (self.payer.pk, 100000))
