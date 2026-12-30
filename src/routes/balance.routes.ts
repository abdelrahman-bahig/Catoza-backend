import { Router } from "express";
import { handle, uuidParams } from "../lib/http.js";
import { requireHouseholdMember } from "../middleware/auth.js";
import { BalanceService } from "../services/balance.service.js";

export const balanceRouter = Router();
uuidParams(balanceRouter, "householdId");

balanceRouter.get(
  "/households/:householdId/balances",
  requireHouseholdMember(),
  handle(async (req, res) => res.json(await BalanceService.getBalances(req.params.householdId as string, req.user!.id)))
);

balanceRouter.get(
  "/households/:householdId/balances/suggestions",
  requireHouseholdMember(),
  handle(async (req, res) =>
    res.json((await BalanceService.getBalances(req.params.householdId as string, req.user!.id)).suggestions)
  )
);
