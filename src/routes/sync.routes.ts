import { Router } from "express";
import { z } from "zod";
import { handle, uuidParams } from "../lib/http.js";
import { requireHouseholdMember } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { SyncService } from "../services/sync.service.js";

export const syncRouter = Router();
uuidParams(syncRouter, "householdId");

const pushSchema = z.object({
  operations: z
    .array(
      z.object({
        operationId: z.guid(),
        householdId: z.guid(),
        entityType: z.enum(["expense", "settlement", "note", "shopping_item"]),
        entityId: z.guid(),
        op: z.enum(["create", "update", "delete"]),
        baseVersion: z.number().int().nonnegative(),
        payload: z.record(z.string(), z.unknown()).default({}),
      })
    )
    .max(50),
});
const pullSchema = z.object({
  cursor: z.string().regex(/^\d{1,18}$/, "Must be a cursor from an earlier response").default("0"),
});
const snapshotSchema = z.object({ afterExpenseId: z.guid().optional() });

syncRouter.post(
  "/push",
  validate({ body: pushSchema }),
  handle(async (req, res) =>
    res.json({ results: await SyncService.push(req.user!.id, req.body.operations) })
  )
);

syncRouter.get(
  "/pull",
  validate({ query: pullSchema }),
  handle(async (req, res) =>
    res.json(await SyncService.pull(req.user!.id, BigInt(req.query.cursor as string)))
  )
);

syncRouter.get(
  "/snapshot/:householdId",
  requireHouseholdMember(),
  validate({ query: snapshotSchema }),
  handle(async (req, res) =>
    res.json(
      await SyncService.snapshot(
        req.user!.id,
        req.params.householdId as string,
        req.query.afterExpenseId as string | undefined
      )
    )
  )
);
