import { Router } from "express";
import { z } from "zod";
import { ApiError } from "../errors.js";
import { handle, idempotencyKey, uuidParams } from "../lib/http.js";
import { createOnce } from "../lib/idempotency.js";
import { signReceiptUrl } from "../lib/receipt-links.js";
import { requireHouseholdMember } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import * as schemas from "../schemas.js";
import { ExpenseService } from "../services/expense.service.js";
import { Notifications } from "../services/notification.service.js";

export const expenseRouter = Router();
uuidParams(expenseRouter, "householdId", "id");

const reasonSchema = z.object({ reason: z.string().max(1000).optional() });
const commentSchema = z.object({ body: z.string().min(1).max(1000) });

expenseRouter.post(
  "/households/:householdId/expenses",
  requireHouseholdMember(),
  validate({ body: schemas.createExpense }),
  handle(async (req, res) => {
    const createdBy = req.user!.id;
    const input = { ...req.body, householdId: req.params.householdId as string, createdBy };
    const { replayed, result } = await createOnce(createdBy, idempotencyKey(req), ["expense", input], (tx) =>
      ExpenseService.createExpense(input, tx)
    );
    if (!replayed) Notifications.expenseCreated(result, createdBy);
    res.status(201).json(result);
  })
);

expenseRouter.get(
  "/households/:householdId/expenses",
  requireHouseholdMember(),
  validate({ query: schemas.listExpenses }),
  handle(async (req, res) =>
    res.json(
      await ExpenseService.listExpenses(
        req.params.householdId as string,
        req.user!.id,
        req.query as unknown as schemas.ListExpenses
      )
    )
  )
);

expenseRouter.get(
  "/expenses/:id",
  handle(async (req, res) => res.json(await ExpenseService.getExpense(req.params.id as string, req.user!.id)))
);

/** A fresh receipt link, for clients whose cached one has expired. */
expenseRouter.get(
  "/expenses/:id/receipt",
  handle(async (req, res) => {
    const { receiptUrl } = await ExpenseService.getExpense(req.params.id as string, req.user!.id);
    if (!receiptUrl) throw ApiError.notFound("This expense has no receipt");
    res.json({ url: signReceiptUrl(receiptUrl) });
  })
);

expenseRouter.patch(
  "/expenses/:id",
  validate({ body: schemas.updateExpense }),
  handle(async (req, res) => {
    const actorId = req.user!.id;
    const { expense, previousIds } = await ExpenseService.updateExpense(req.params.id as string, actorId, req.body);
    if (previousIds) Notifications.expenseChanged(expense, actorId, previousIds);
    res.json(expense);
  })
);

expenseRouter.post(
  "/expenses/:id/cancel",
  handle(async (req, res) => {
    const actorId = req.user!.id;
    const { expense, changed } = await ExpenseService.cancelExpense(req.params.id as string, actorId);
    if (changed) Notifications.expenseCancelled(expense, actorId);
    res.json(expense);
  })
);

expenseRouter.post(
  "/expenses/:id/dispute",
  validate({ body: reasonSchema }),
  handle(async (req, res) => {
    const actorId = req.user!.id;
    const { expense, changed } = await ExpenseService.disputeExpense(
      req.params.id as string,
      actorId,
      req.body.reason
    );
    if (changed) Notifications.expenseDisputed(expense, actorId);
    res.json(expense);
  })
);

expenseRouter.post(
  "/expenses/:id/resolve",
  validate({ body: reasonSchema }),
  handle(async (req, res) => {
    const actorId = req.user!.id;
    const { expense, disputedBy } = await ExpenseService.resolveDispute(
      req.params.id as string,
      actorId,
      req.body.reason
    );
    Notifications.disputeResolved(expense, actorId, disputedBy);
    res.json(expense);
  })
);

expenseRouter.post(
  "/expenses/:id/comments",
  validate({ body: commentSchema }),
  handle(async (req, res) => {
    const authorId = req.user!.id;
    const { comment, expense } = await ExpenseService.addComment(req.params.id as string, authorId, req.body.body);
    Notifications.commentAdded(expense, authorId);
    res.status(201).json(comment);
  })
);
