import { Router } from "express";
import { handle, idempotencyKey, uuidParams } from "../lib/http.js";
import { createOnce } from "../lib/idempotency.js";
import { requireHouseholdMember } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import * as schemas from "../schemas.js";
import { Notifications } from "../services/notification.service.js";
import { SettlementService } from "../services/settlement.service.js";

export const settlementRouter = Router();
uuidParams(settlementRouter, "householdId", "id");

settlementRouter.post(
  "/households/:householdId/settlements",
  requireHouseholdMember(),
  validate({ body: schemas.createSettlement }),
  handle(async (req, res) => {
    const createdBy = req.user!.id;
    const input = { ...req.body, householdId: req.params.householdId as string, createdBy };
    const { replayed, result } = await createOnce(createdBy, idempotencyKey(req), ["settlement", input], (tx) =>
      SettlementService.createSettlement(input, tx)
    );
    if (!replayed) Notifications.settlement(result, createdBy);
    res.status(201).json(result);
  })
);

settlementRouter.get(
  "/households/:householdId/settlements",
  requireHouseholdMember(),
  validate({ query: schemas.page }),
  handle(async (req, res) =>
    res.json(
      await SettlementService.listSettlements(
        req.params.householdId as string,
        req.user!.id,
        req.query as unknown as schemas.Page
      )
    )
  )
);

settlementRouter.patch(
  "/settlements/:id",
  validate({ body: schemas.updateSettlement }),
  handle(async (req, res) =>
    res.json(await SettlementService.setMethod(req.params.id as string, req.user!.id, req.body.method))
  )
);

settlementRouter.post(
  "/settlements/:id/confirm",
  handle(async (req, res) => {
    const { settlement, changed } = await SettlementService.confirmSettlement(req.params.id as string, req.user!.id);
    if (changed) Notifications.settlement(settlement, req.user!.id);
    res.json(settlement);
  })
);

settlementRouter.post(
  "/settlements/:id/reject",
  handle(async (req, res) => {
    const { settlement, changed } = await SettlementService.rejectSettlement(req.params.id as string, req.user!.id);
    if (changed) Notifications.settlement(settlement, req.user!.id);
    res.json(settlement);
  })
);
