import { Router } from "express";
import { z } from "zod";
import { handle, uuidParams } from "../lib/http.js";
import { requireHouseholdAdmin, requireHouseholdMember } from "../middleware/auth.js";
import { rateLimit } from "../middleware/rate-limit.js";
import { validate } from "../middleware/validate.js";
import * as schemas from "../schemas.js";
import { HouseholdService } from "../services/household.service.js";
import { Notifications } from "../services/notification.service.js";

export const householdRouter = Router();
uuidParams(householdRouter, "id");

const joinSchema = z.object({ inviteCode: z.string().min(4).max(32) });
const joinLimit = rateLimit({ name: "join", max: 30, windowSeconds: 3600, key: (r) => r.user!.id });

householdRouter.get(
  "/my",
  handle(async (req, res) => res.json(await HouseholdService.getUserHouseholds(req.user!.id)))
);

householdRouter.post(
  "/",
  validate({ body: schemas.createHousehold }),
  handle(async (req, res) =>
    res.status(201).json(await HouseholdService.createHousehold(req.user!.id, req.body))
  )
);

householdRouter.post(
  "/join",
  joinLimit,
  validate({ body: joinSchema }),
  handle(async (req, res) => {
    const joined = await HouseholdService.joinByInviteCode(req.user!.id, req.body.inviteCode);
    Notifications.memberJoined(joined.household, req.user!.id);
    res.json(joined);
  })
);

householdRouter.post(
  "/join/preview",
  joinLimit, // shared with joining, so it can't be used to guess codes faster
  validate({ body: joinSchema }),
  handle(async (req, res) => res.json(await HouseholdService.previewInvite(req.user!.id, req.body.inviteCode)))
);

householdRouter.get(
  "/:id/members",
  requireHouseholdMember("id"),
  handle(async (req, res) => res.json(await HouseholdService.listMembers(req.params.id as string)))
);

householdRouter.patch(
  "/:id",
  requireHouseholdMember("id"),
  validate({ body: schemas.updateHousehold }),
  handle(async (req, res) => res.json(await HouseholdService.updateHousehold(req.params.id as string, req.body)))
);

householdRouter.post(
  "/:id/invite-code",
  requireHouseholdMember("id"),
  requireHouseholdAdmin,
  handle(async (req, res) => res.json(await HouseholdService.generateNewInviteCode(req.params.id as string)))
);

householdRouter.patch(
  "/memberships/:id",
  validate({ body: schemas.updateMembership }),
  handle(async (req, res) =>
    res.json(await HouseholdService.updateMembership(req.params.id as string, req.user!.id, req.body))
  )
);
