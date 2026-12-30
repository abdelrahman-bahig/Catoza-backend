import { Request, Router } from "express";
import { handle, idempotencyKey, uuidParams } from "../lib/http.js";
import { createOnce } from "../lib/idempotency.js";
import { requireHouseholdMember } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import * as schemas from "../schemas.js";
import { HouseholdLifeService as Life } from "../services/household-life.service.js";
import { Notifications } from "../services/notification.service.js";
import { RecurringService } from "../services/recurring.service.js";

export const householdLifeRouter = Router();
uuidParams(householdLifeRouter, "householdId", "id");

const household = (req: Request) => req.params.householdId as string;
const id = (req: Request) => req.params.id as string;
const user = (req: Request) => req.user!.id;
const page = (req: Request) => req.query as unknown as schemas.Page;
const paged = validate({ query: schemas.page });

// === NOTES ===
householdLifeRouter.post(
  "/households/:householdId/notes",
  requireHouseholdMember(),
  validate({ body: schemas.createNote }),
  handle(async (req, res) => {
    const note = await Life.createNote({ ...req.body, householdId: household(req), authorId: user(req) });
    Notifications.noteReceived(note, user(req));
    res.status(201).json(note);
  })
);
householdLifeRouter.get(
  "/households/:householdId/notes",
  requireHouseholdMember(),
  paged,
  handle(async (req, res) => res.json(await Life.listNotes(household(req), user(req), page(req))))
);
householdLifeRouter.patch(
  "/notes/:id",
  validate({ body: schemas.updateNote }),
  handle(async (req, res) => res.json(await Life.updateNote(id(req), user(req), req.body)))
);
householdLifeRouter.post(
  "/notes/:id/read",
  handle(async (req, res) => res.json(await Life.markNoteAsRead(id(req), user(req))))
);
householdLifeRouter.delete(
  "/notes/:id",
  handle(async (req, res) => {
    await Life.deleteNote(id(req), user(req));
    res.json({ success: true });
  })
);

// === CHORES ===
householdLifeRouter.post(
  "/households/:householdId/chores",
  requireHouseholdMember(),
  validate({ body: schemas.createChore }),
  handle(async (req, res) => {
    const { chore, turn } = await Life.createChore({ ...req.body, householdId: household(req) });
    Notifications.choreAssigned(turn, user(req));
    res.status(201).json(chore);
  })
);
householdLifeRouter.get(
  "/households/:householdId/chores",
  requireHouseholdMember(),
  handle(async (req, res) => res.json(await Life.listChores(household(req))))
);
householdLifeRouter.get(
  "/households/:householdId/chores/assignments",
  requireHouseholdMember(),
  paged,
  handle(async (req, res) => res.json(await Life.listChoreAssignments(household(req), page(req))))
);
householdLifeRouter.patch(
  "/chores/assignments/:id",
  validate({ body: schemas.updateAssignment }),
  handle(async (req, res) => {
    const { assignment, next } = await Life.updateChoreAssignment(id(req), req.body.status, user(req));
    if (next) Notifications.choreAssigned(next, user(req));
    res.json(assignment);
  })
);

// === SHOPPING ITEMS ===
householdLifeRouter.post(
  "/households/:householdId/shopping",
  requireHouseholdMember(),
  validate({ body: schemas.createShoppingItem }),
  handle(async (req, res) =>
    res
      .status(201)
      .json(await Life.addShoppingItem({ ...req.body, householdId: household(req), addedBy: user(req) }))
  )
);
householdLifeRouter.get(
  "/households/:householdId/shopping",
  requireHouseholdMember(),
  paged,
  handle(async (req, res) => res.json(await Life.listShoppingItems(household(req), page(req))))
);
householdLifeRouter.patch(
  "/shopping/:id",
  validate({ body: schemas.updateShoppingItem }),
  handle(async (req, res) => res.json(await Life.updateShoppingItem(id(req), user(req), req.body)))
);
householdLifeRouter.delete(
  "/shopping/:id",
  handle(async (req, res) => {
    await Life.deleteShoppingItem(id(req), user(req));
    res.json({ success: true });
  })
);
householdLifeRouter.post(
  "/households/:householdId/shopping/to-expense",
  requireHouseholdMember(),
  validate({ body: schemas.convertShopping }),
  handle(async (req, res) => {
    const input = { ...req.body, householdId: household(req), actorId: user(req) };
    const { replayed, result } = await createOnce(user(req), idempotencyKey(req), ["to-expense", input], (tx) =>
      Life.convertShoppingItemsToExpense(input, tx)
    );
    if (!replayed) Notifications.expenseCreated(result, user(req));
    res.status(201).json(result);
  })
);

// === POLLS ===
householdLifeRouter.post(
  "/households/:householdId/polls",
  requireHouseholdMember(),
  validate({ body: schemas.createPoll }),
  handle(async (req, res) => {
    const poll = await Life.createPoll({ ...req.body, householdId: household(req), createdBy: user(req) });
    Notifications.pollCreated(poll, user(req));
    res.status(201).json(poll);
  })
);
householdLifeRouter.get(
  "/households/:householdId/polls",
  requireHouseholdMember(),
  paged,
  handle(async (req, res) => res.json(await Life.listPolls(household(req), page(req))))
);
householdLifeRouter.post(
  "/polls/:id/vote",
  validate({ body: schemas.vote }),
  handle(async (req, res) => res.json(await Life.votePoll(id(req), req.body.pollOptionId, user(req))))
);
householdLifeRouter.post(
  "/polls/:id/close",
  handle(async (req, res) => res.json(await Life.closePoll(id(req), user(req))))
);

// === AWAY PERIODS ===
householdLifeRouter.post(
  "/households/:householdId/away-periods",
  requireHouseholdMember(),
  validate({ body: schemas.createAwayPeriod }),
  handle(async (req, res) =>
    res
      .status(201)
      .json(await Life.addAwayPeriod({ ...req.body, householdId: household(req), userId: user(req) }))
  )
);
householdLifeRouter.get(
  "/households/:householdId/away-periods",
  requireHouseholdMember(),
  paged,
  handle(async (req, res) => res.json(await Life.listAwayPeriods(household(req), page(req))))
);

// === RECURRING EXPENSES ===
householdLifeRouter.post(
  "/households/:householdId/recurring",
  requireHouseholdMember(),
  validate({ body: schemas.createRecurring }),
  handle(async (req, res) =>
    res.status(201).json(await RecurringService.create({ ...req.body, householdId: household(req) }, user(req)))
  )
);
householdLifeRouter.get(
  "/households/:householdId/recurring",
  requireHouseholdMember(),
  handle(async (req, res) => res.json(await RecurringService.list(household(req), user(req))))
);
householdLifeRouter.patch(
  "/recurring/:id",
  validate({ body: schemas.updateRecurring }),
  handle(async (req, res) => res.json(await RecurringService.update(id(req), user(req), req.body)))
);
householdLifeRouter.delete(
  "/recurring/:id",
  handle(async (req, res) => res.json(await RecurringService.remove(id(req), user(req))))
);
