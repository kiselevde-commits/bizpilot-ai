import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const migrationPath = fileURLToPath(
  new URL(
    "../../prisma/migrations/20261124000100_commercial_core_workspace_guards/migration.sql",
    import.meta.url,
  ),
);

const sql = readFileSync(migrationPath, "utf8");

describe("Commercial Core workspace guard migration", () => {
  it.each([
    "Contact",
    "Company",
    "Proposal",
    "ProposalRevision",
    "ProposalAcceptance",
    "Order",
    "OrderItem",
    "Payment",
    "Refund",
    "FinancialLedgerEvent",
  ])("installs a before insert/update trigger on %s", (table) => {
    expect(sql).toContain(`CREATE TRIGGER "${table}_commercial_workspace_guard"`);
    expect(sql).toContain(`ON "${table}"`);
    expect(sql).toMatch(/BEFORE INSERT OR UPDATE/);
  });

  it("checks every client/proposal/order/finance workspace link before creating triggers", () => {
    for (const rule of [
      "Contact.companyId",
      "Proposal.companyId",
      "Proposal.contactId",
      "Proposal.currentRevisionId",
      "ProposalRevision.proposalId",
      "ProposalAcceptance.revisionId",
      "Order.proposalId",
      "Order.acceptedRevisionId",
      "OrderItem.orderId",
      "Payment.orderId",
      "Refund.orderId",
      "Refund.paymentId",
      "FinancialLedgerEvent.orderId",
      "FinancialLedgerEvent.paymentId",
      "FinancialLedgerEvent.refundId",
    ]) {
      expect(sql).toContain(`'${rule}'`);
    }
  });

  it.each([
    "Contact",
    "Company",
    "Proposal",
    "ProposalRevision",
    "ProposalAcceptance",
    "Order",
    "OrderItem",
    "Payment",
    "Refund",
    "FinancialLedgerEvent",
  ])("keeps %s.workspaceId immutable inside its guard", (table) => {
    expect(sql).toContain(
      `"commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", '${table}.workspaceId')`,
    );
  });

  it("freezes ProposalItem.revisionId because its tenant is derived from the revision", () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION "commercial_guard_proposal_item"');
    expect(sql).toContain('CREATE TRIGGER "ProposalItem_commercial_workspace_guard"');
    expect(sql).toContain('BEFORE UPDATE OF "revisionId"');
    expect(sql).toContain('ON "ProposalItem"');
    expect(sql).toContain("'ProposalItem.revisionId'");
    expect(sql).toContain("positions are replaced, not moved between revisions");
  });

  it("freezes ProposalRevision.proposalId so a revision cannot move between proposals", () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION "commercial_guard_proposal_revision"');
    expect(sql).toContain('IF OLD."proposalId" IS DISTINCT FROM NEW."proposalId" THEN');
    expect(sql).toContain("revisions cannot be moved between proposals");
  });

  it("documents why ProposalItem needs no preflight rule", () => {
    expect(sql).toContain("ProposalItem has no workspaceId of its own");
    expect(sql).toContain("no preflight rule or data repair exists for this table");
  });

  it("rejects direct User.workspaceId and Workspace.id changes", () => {
    expect(sql).toContain('CREATE TRIGGER "User_commercial_workspace_ownership_guard"');
    expect(sql).toContain('BEFORE UPDATE OF "workspaceId" ON "User"');
    expect(sql).toContain(
      `"commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'User.workspaceId')`,
    );

    expect(sql).toContain('CREATE TRIGGER "Workspace_commercial_workspace_identity_guard"');
    expect(sql).toContain('BEFORE UPDATE OF "id" ON "Workspace"');
    expect(sql).toContain("'Workspace.id'");
  });

  it("documents the immutable ownership rule and the ON UPDATE CASCADE risk", () => {
    expect(sql).toContain("commercial_workspace_ownership violated");
    expect(sql).toContain("ON UPDATE CASCADE");
    expect(sql).toContain("Workspace ownership is immutable");
  });

  it("aborts on pre-existing violations without deleting or rewriting data", () => {
    expect(sql).toContain("commercial workspace link preflight failed");
    expect(sql).toContain("no rows were changed");
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bALTER\s+TABLE\b/i);
  });
});
