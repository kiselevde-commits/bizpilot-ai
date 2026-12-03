-- Commercial Core: DB-level workspace guards for commercial foreign keys and
-- immutable tenant ownership (workspaceId).
--
-- The service layer already scopes every read/write by workspace, but ordinary
-- foreign keys only prove that a referenced row exists, not that it belongs to
-- the same tenant. These triggers close that gap for every commercial relation
-- (Company, Contact, Proposal, revisions, orders, payments and ledger rows).
--
-- ProposalItem is the one child without its own workspaceId: its tenant is
-- derived through ProposalRevision. There is nothing to compare in a preflight
-- (see the ProposalItem guard below), so instead the update that could move an
-- existing position across tenants is rejected directly.
--
-- Safety: the preflight below never deletes or rewrites data. If an existing
-- database already contains a cross-workspace link, the migration aborts with a
-- readable summary and leaves every row untouched so an operator can decide how
-- to repair it.

DO $$
DECLARE
  v_summary text;
BEGIN
  WITH violations(rule, rows) AS (
    SELECT 'Contact.companyId', count(*)
    FROM "Contact" c
    JOIN "Company" co ON co."id" = c."companyId"
    WHERE c."companyId" IS NOT NULL
      AND co."workspaceId" <> c."workspaceId"

    UNION ALL

    SELECT 'Contact.createdById', count(*)
    FROM "Contact" c
    JOIN "User" u ON u."id" = c."createdById"
    WHERE u."workspaceId" <> c."workspaceId"

    UNION ALL

    SELECT 'Contact.updatedById', count(*)
    FROM "Contact" c
    JOIN "User" u ON u."id" = c."updatedById"
    WHERE u."workspaceId" <> c."workspaceId"

    UNION ALL

    SELECT 'Company.createdById', count(*)
    FROM "Company" c
    JOIN "User" u ON u."id" = c."createdById"
    WHERE u."workspaceId" <> c."workspaceId"

    UNION ALL

    SELECT 'Company.updatedById', count(*)
    FROM "Company" c
    JOIN "User" u ON u."id" = c."updatedById"
    WHERE u."workspaceId" <> c."workspaceId"

    UNION ALL

    SELECT 'Proposal.companyId', count(*)
    FROM "Proposal" p
    JOIN "Company" co ON co."id" = p."companyId"
    WHERE p."companyId" IS NOT NULL
      AND co."workspaceId" <> p."workspaceId"

    UNION ALL

    SELECT 'Proposal.contactId', count(*)
    FROM "Proposal" p
    JOIN "Contact" c ON c."id" = p."contactId"
    WHERE p."contactId" IS NOT NULL
      AND c."workspaceId" <> p."workspaceId"

    UNION ALL

    SELECT 'Proposal.currentRevisionId', count(*)
    FROM "Proposal" p
    JOIN "ProposalRevision" r ON r."id" = p."currentRevisionId"
    WHERE p."currentRevisionId" IS NOT NULL
      AND (
        r."workspaceId" <> p."workspaceId"
        OR r."proposalId" <> p."id"
      )

    UNION ALL

    SELECT 'Proposal.createdById', count(*)
    FROM "Proposal" p
    JOIN "User" u ON u."id" = p."createdById"
    WHERE u."workspaceId" <> p."workspaceId"

    UNION ALL

    SELECT 'Proposal.updatedById', count(*)
    FROM "Proposal" p
    JOIN "User" u ON u."id" = p."updatedById"
    WHERE u."workspaceId" <> p."workspaceId"

    UNION ALL

    SELECT 'ProposalRevision.proposalId', count(*)
    FROM "ProposalRevision" r
    JOIN "Proposal" p ON p."id" = r."proposalId"
    WHERE p."workspaceId" <> r."workspaceId"

    UNION ALL

    SELECT 'ProposalRevision.createdById', count(*)
    FROM "ProposalRevision" r
    JOIN "User" u ON u."id" = r."createdById"
    WHERE u."workspaceId" <> r."workspaceId"

    UNION ALL

    SELECT 'ProposalAcceptance.revisionId', count(*)
    FROM "ProposalAcceptance" a
    JOIN "ProposalRevision" r ON r."id" = a."revisionId"
    WHERE r."workspaceId" <> a."workspaceId"

    UNION ALL

    SELECT 'ProposalAcceptance.acceptedById', count(*)
    FROM "ProposalAcceptance" a
    JOIN "User" u ON u."id" = a."acceptedById"
    WHERE u."workspaceId" <> a."workspaceId"

    UNION ALL

    SELECT 'Order.proposalId', count(*)
    FROM "Order" o
    JOIN "Proposal" p ON p."id" = o."proposalId"
    WHERE p."workspaceId" <> o."workspaceId"

    UNION ALL

    SELECT 'Order.acceptedRevisionId', count(*)
    FROM "Order" o
    JOIN "ProposalRevision" r ON r."id" = o."acceptedRevisionId"
    WHERE r."workspaceId" <> o."workspaceId"
       OR r."proposalId" <> o."proposalId"

    UNION ALL

    SELECT 'Order.companyId', count(*)
    FROM "Order" o
    JOIN "Company" co ON co."id" = o."companyId"
    WHERE o."companyId" IS NOT NULL
      AND co."workspaceId" <> o."workspaceId"

    UNION ALL

    SELECT 'Order.contactId', count(*)
    FROM "Order" o
    JOIN "Contact" c ON c."id" = o."contactId"
    WHERE o."contactId" IS NOT NULL
      AND c."workspaceId" <> o."workspaceId"

    UNION ALL

    SELECT 'Order.createdById', count(*)
    FROM "Order" o
    JOIN "User" u ON u."id" = o."createdById"
    WHERE u."workspaceId" <> o."workspaceId"

    UNION ALL

    SELECT 'Order.updatedById', count(*)
    FROM "Order" o
    JOIN "User" u ON u."id" = o."updatedById"
    WHERE u."workspaceId" <> o."workspaceId"

    UNION ALL

    SELECT 'OrderItem.orderId', count(*)
    FROM "OrderItem" i
    JOIN "Order" o ON o."id" = i."orderId"
    WHERE o."workspaceId" <> i."workspaceId"

    UNION ALL

    SELECT 'Payment.orderId', count(*)
    FROM "Payment" pay
    JOIN "Order" o ON o."id" = pay."orderId"
    WHERE o."workspaceId" <> pay."workspaceId"

    UNION ALL

    SELECT 'Payment.recordedById', count(*)
    FROM "Payment" pay
    JOIN "User" u ON u."id" = pay."recordedById"
    WHERE u."workspaceId" <> pay."workspaceId"

    UNION ALL

    SELECT 'Refund.orderId', count(*)
    FROM "Refund" r
    JOIN "Order" o ON o."id" = r."orderId"
    WHERE o."workspaceId" <> r."workspaceId"

    UNION ALL

    SELECT 'Refund.paymentId', count(*)
    FROM "Refund" r
    JOIN "Payment" pay ON pay."id" = r."paymentId"
    WHERE r."paymentId" IS NOT NULL
      AND (
        pay."workspaceId" <> r."workspaceId"
        OR pay."orderId" <> r."orderId"
      )

    UNION ALL

    SELECT 'Refund.recordedById', count(*)
    FROM "Refund" r
    JOIN "User" u ON u."id" = r."recordedById"
    WHERE u."workspaceId" <> r."workspaceId"

    UNION ALL

    SELECT 'FinancialLedgerEvent.orderId', count(*)
    FROM "FinancialLedgerEvent" e
    JOIN "Order" o ON o."id" = e."orderId"
    WHERE o."workspaceId" <> e."workspaceId"

    UNION ALL

    SELECT 'FinancialLedgerEvent.paymentId', count(*)
    FROM "FinancialLedgerEvent" e
    JOIN "Payment" pay ON pay."id" = e."paymentId"
    WHERE e."paymentId" IS NOT NULL
      AND (
        pay."workspaceId" <> e."workspaceId"
        OR pay."orderId" <> e."orderId"
      )

    UNION ALL

    SELECT 'FinancialLedgerEvent.refundId', count(*)
    FROM "FinancialLedgerEvent" e
    JOIN "Refund" r ON r."id" = e."refundId"
    WHERE e."refundId" IS NOT NULL
      AND (
        r."workspaceId" <> e."workspaceId"
        OR r."orderId" <> e."orderId"
      )

    UNION ALL

    SELECT 'FinancialLedgerEvent.actorId', count(*)
    FROM "FinancialLedgerEvent" e
    JOIN "User" u ON u."id" = e."actorId"
    WHERE u."workspaceId" <> e."workspaceId"
  )
  SELECT string_agg(rule || '=' || rows, ', ' ORDER BY rule)
  INTO v_summary
  FROM violations
  WHERE rows > 0;

  IF v_summary IS NOT NULL THEN
    RAISE EXCEPTION
      'commercial workspace link preflight failed (%), no rows were changed; repair these links and rerun the migration',
      v_summary
      USING ERRCODE = '23503';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_assert_company_in_workspace"(
  p_company_id text,
  p_workspace_id text,
  p_rule text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_company_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "Company" c
    WHERE c."id" = p_company_id
      AND c."workspaceId" = p_workspace_id
  ) THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', p_rule
      USING ERRCODE = '23503',
            HINT = 'The linked row must belong to the same workspace as its parent.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_assert_contact_in_workspace"(
  p_contact_id text,
  p_workspace_id text,
  p_rule text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_contact_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "Contact" c
    WHERE c."id" = p_contact_id
      AND c."workspaceId" = p_workspace_id
  ) THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', p_rule
      USING ERRCODE = '23503',
            HINT = 'The linked row must belong to the same workspace as its parent.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_assert_user_in_workspace"(
  p_user_id text,
  p_workspace_id text,
  p_rule text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_user_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "User" u
    WHERE u."id" = p_user_id
      AND u."workspaceId" = p_workspace_id
  ) THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', p_rule
      USING ERRCODE = '23503',
            HINT = 'The linked row must belong to the same workspace as its parent.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_assert_proposal_in_workspace"(
  p_proposal_id text,
  p_workspace_id text,
  p_rule text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_proposal_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "Proposal" p
    WHERE p."id" = p_proposal_id
      AND p."workspaceId" = p_workspace_id
  ) THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', p_rule
      USING ERRCODE = '23503',
            HINT = 'The linked row must belong to the same workspace as its parent.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_assert_revision_in_workspace"(
  p_revision_id text,
  p_workspace_id text,
  p_rule text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_revision_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "ProposalRevision" r
    WHERE r."id" = p_revision_id
      AND r."workspaceId" = p_workspace_id
  ) THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', p_rule
      USING ERRCODE = '23503',
            HINT = 'The linked row must belong to the same workspace as its parent.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_assert_order_in_workspace"(
  p_order_id text,
  p_workspace_id text,
  p_rule text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_order_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "Order" o
    WHERE o."id" = p_order_id
      AND o."workspaceId" = p_workspace_id
  ) THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', p_rule
      USING ERRCODE = '23503',
            HINT = 'The linked row must belong to the same workspace as its parent.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_assert_payment_in_workspace"(
  p_payment_id text,
  p_order_id text,
  p_workspace_id text,
  p_rule text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_payment_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "Payment" pay
    WHERE pay."id" = p_payment_id
      AND pay."workspaceId" = p_workspace_id
      AND pay."orderId" = p_order_id
  ) THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', p_rule
      USING ERRCODE = '23503',
            HINT = 'The linked row must belong to the same workspace and order as its parent.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_assert_refund_in_workspace"(
  p_refund_id text,
  p_order_id text,
  p_workspace_id text,
  p_rule text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_refund_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "Refund" r
    WHERE r."id" = p_refund_id
      AND r."workspaceId" = p_workspace_id
      AND r."orderId" = p_order_id
  ) THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', p_rule
      USING ERRCODE = '23503',
            HINT = 'The linked row must belong to the same workspace and order as its parent.';
  END IF;
END;
$$;

-- Tenant ownership is immutable.
--
-- Foreign keys prove that a referenced row exists, not that it belongs to the
-- same tenant. Without this explicit check a direct SQL UPDATE could move a
-- referenced parent (Company, Contact, Proposal, ProposalRevision, Order,
-- Payment, ...) or a User to another Workspace while existing children keep the
-- old workspaceId, bypassing the API and service layer. The product has no
-- cross-workspace transfer workflow, so the change is rejected with SQLSTATE
-- 23503.
--
-- Workspace.id is protected separately below. Every Workspace foreign key is
-- ON UPDATE CASCADE, so a Workspace.id rename would otherwise cascade a new
-- tenant key into every row and silently bypass these per-row checks.
CREATE OR REPLACE FUNCTION "commercial_assert_workspace_ownership_immutable"(
  p_old_workspace_id text,
  p_new_workspace_id text,
  p_rule text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_old_workspace_id IS DISTINCT FROM p_new_workspace_id THEN
    RAISE EXCEPTION 'commercial_workspace_ownership violated: %', p_rule
      USING ERRCODE = '23503',
            HINT = 'Workspace ownership is immutable; cross-workspace transfers are not supported.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_guard_contact"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'Contact.workspaceId');
  END IF;

  PERFORM "commercial_assert_company_in_workspace"(NEW."companyId", NEW."workspaceId", 'Contact.companyId');
  PERFORM "commercial_assert_user_in_workspace"(NEW."createdById", NEW."workspaceId", 'Contact.createdById');
  PERFORM "commercial_assert_user_in_workspace"(NEW."updatedById", NEW."workspaceId", 'Contact.updatedById');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_guard_company"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'Company.workspaceId');
  END IF;

  PERFORM "commercial_assert_user_in_workspace"(NEW."createdById", NEW."workspaceId", 'Company.createdById');
  PERFORM "commercial_assert_user_in_workspace"(NEW."updatedById", NEW."workspaceId", 'Company.updatedById');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_guard_proposal"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'Proposal.workspaceId');
  END IF;

  PERFORM "commercial_assert_company_in_workspace"(NEW."companyId", NEW."workspaceId", 'Proposal.companyId');
  PERFORM "commercial_assert_contact_in_workspace"(NEW."contactId", NEW."workspaceId", 'Proposal.contactId');
  PERFORM "commercial_assert_user_in_workspace"(NEW."createdById", NEW."workspaceId", 'Proposal.createdById');
  PERFORM "commercial_assert_user_in_workspace"(NEW."updatedById", NEW."workspaceId", 'Proposal.updatedById');

  IF NEW."currentRevisionId" IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "ProposalRevision" r
    WHERE r."id" = NEW."currentRevisionId"
      AND r."workspaceId" = NEW."workspaceId"
      AND r."proposalId" = NEW."id"
  ) THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', 'Proposal.currentRevisionId'
      USING ERRCODE = '23503',
            HINT = 'The current revision must belong to the same workspace and proposal.';
  END IF;

  RETURN NEW;
END;
$$;

-- A revision is owned by exactly one Proposal, and both
-- Proposal.currentRevisionId and Order.acceptedRevisionId point at it. Linking a
-- revision to another Proposal of the same Workspace still satisfies the
-- workspace check below, yet would leave those pointers referring to a revision
-- of a different proposal. There is no "move revision" workflow, so the link is
-- frozen on UPDATE (SQLSTATE 23503). INSERT and ordinary field edits stay allowed.
CREATE OR REPLACE FUNCTION "commercial_guard_proposal_revision"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'ProposalRevision.workspaceId');

    IF OLD."proposalId" IS DISTINCT FROM NEW."proposalId" THEN
      RAISE EXCEPTION 'commercial_workspace_links violated: %', 'ProposalRevision.proposalId'
        USING ERRCODE = '23503',
              HINT = 'ProposalRevision.proposalId is immutable: revisions cannot be moved between proposals.';
    END IF;
  END IF;

  PERFORM "commercial_assert_proposal_in_workspace"(NEW."proposalId", NEW."workspaceId", 'ProposalRevision.proposalId');
  PERFORM "commercial_assert_user_in_workspace"(NEW."createdById", NEW."workspaceId", 'ProposalRevision.createdById');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_guard_proposal_acceptance"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'ProposalAcceptance.workspaceId');
  END IF;

  PERFORM "commercial_assert_revision_in_workspace"(NEW."revisionId", NEW."workspaceId", 'ProposalAcceptance.revisionId');
  PERFORM "commercial_assert_user_in_workspace"(NEW."acceptedById", NEW."workspaceId", 'ProposalAcceptance.acceptedById');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_guard_order"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'Order.workspaceId');
  END IF;

  PERFORM "commercial_assert_proposal_in_workspace"(NEW."proposalId", NEW."workspaceId", 'Order.proposalId');
  PERFORM "commercial_assert_company_in_workspace"(NEW."companyId", NEW."workspaceId", 'Order.companyId');
  PERFORM "commercial_assert_contact_in_workspace"(NEW."contactId", NEW."workspaceId", 'Order.contactId');
  PERFORM "commercial_assert_user_in_workspace"(NEW."createdById", NEW."workspaceId", 'Order.createdById');
  PERFORM "commercial_assert_user_in_workspace"(NEW."updatedById", NEW."workspaceId", 'Order.updatedById');

  IF NEW."acceptedRevisionId" IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "ProposalRevision" r
    WHERE r."id" = NEW."acceptedRevisionId"
      AND r."workspaceId" = NEW."workspaceId"
      AND r."proposalId" = NEW."proposalId"
  ) THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', 'Order.acceptedRevisionId'
      USING ERRCODE = '23503',
            HINT = 'The accepted revision must belong to the same workspace and proposal as the order.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_guard_order_item"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'OrderItem.workspaceId');
  END IF;

  PERFORM "commercial_assert_order_in_workspace"(NEW."orderId", NEW."workspaceId", 'OrderItem.orderId');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_guard_payment"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'Payment.workspaceId');
  END IF;

  PERFORM "commercial_assert_order_in_workspace"(NEW."orderId", NEW."workspaceId", 'Payment.orderId');
  PERFORM "commercial_assert_user_in_workspace"(NEW."recordedById", NEW."workspaceId", 'Payment.recordedById');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_guard_refund"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'Refund.workspaceId');
  END IF;

  PERFORM "commercial_assert_order_in_workspace"(NEW."orderId", NEW."workspaceId", 'Refund.orderId');
  PERFORM "commercial_assert_payment_in_workspace"(NEW."paymentId", NEW."orderId", NEW."workspaceId", 'Refund.paymentId');
  PERFORM "commercial_assert_user_in_workspace"(NEW."recordedById", NEW."workspaceId", 'Refund.recordedById');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "commercial_guard_financial_ledger_event"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'FinancialLedgerEvent.workspaceId');
  END IF;

  PERFORM "commercial_assert_order_in_workspace"(NEW."orderId", NEW."workspaceId", 'FinancialLedgerEvent.orderId');
  PERFORM "commercial_assert_payment_in_workspace"(NEW."paymentId", NEW."orderId", NEW."workspaceId", 'FinancialLedgerEvent.paymentId');
  PERFORM "commercial_assert_refund_in_workspace"(NEW."refundId", NEW."orderId", NEW."workspaceId", 'FinancialLedgerEvent.refundId');
  PERFORM "commercial_assert_user_in_workspace"(NEW."actorId", NEW."workspaceId", 'FinancialLedgerEvent.actorId');
  RETURN NEW;
END;
$$;

-- ProposalItem has no workspaceId of its own, so its tenant exists only through
-- ProposalRevision -> Proposal. A cross-tenant row therefore cannot be detected
-- "at rest": a position has a single revision link and nothing else to compare,
-- which is why no preflight rule or data repair exists for this table. Any
-- Revision -> Proposal mismatch is already reported by the
-- 'ProposalRevision.proposalId' preflight rule above, and an item cannot add a
-- second tenant reference. The only tenant-escaping write is re-pointing an
-- existing position at a revision of another Workspace: the guards above only
-- validate the row being written and never re-check existing item links, so
-- such an update would silently attach Workspace A line items to a Workspace B
-- proposal. The service layer replaces draft positions (deleteMany + createMany
-- scoped by the locked revision) and never changes revisionId, and the product
-- has no "move position to another revision" flow, so revisionId is immutable.
-- INSERT stays allowed: a new position simply belongs to the revision it is
-- inserted into. Violations are reported with SQLSTATE 23503 like the rest of
-- the guards, so API error handling keeps working unchanged.
CREATE OR REPLACE FUNCTION "commercial_guard_proposal_item"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD."revisionId" IS DISTINCT FROM NEW."revisionId" THEN
    RAISE EXCEPTION 'commercial_workspace_links violated: %', 'ProposalItem.revisionId'
      USING ERRCODE = '23503',
            HINT = 'ProposalItem.revisionId is immutable: positions are replaced, not moved between revisions.';
  END IF;
  RETURN NEW;
END;
$$;

-- Each commercial trigger above also rejects UPDATE of workspaceId through
-- commercial_assert_workspace_ownership_immutable. Together with the User and
-- Workspace triggers below they keep tenant ownership immutable, so no parent
-- can be moved away from its children through direct SQL.
DROP TRIGGER IF EXISTS "Contact_commercial_workspace_guard" ON "Contact";
CREATE TRIGGER "Contact_commercial_workspace_guard"
BEFORE INSERT OR UPDATE ON "Contact"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_contact"();

DROP TRIGGER IF EXISTS "Company_commercial_workspace_guard" ON "Company";
CREATE TRIGGER "Company_commercial_workspace_guard"
BEFORE INSERT OR UPDATE ON "Company"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_company"();

DROP TRIGGER IF EXISTS "Proposal_commercial_workspace_guard" ON "Proposal";
CREATE TRIGGER "Proposal_commercial_workspace_guard"
BEFORE INSERT OR UPDATE ON "Proposal"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_proposal"();

DROP TRIGGER IF EXISTS "ProposalRevision_commercial_workspace_guard" ON "ProposalRevision";
CREATE TRIGGER "ProposalRevision_commercial_workspace_guard"
BEFORE INSERT OR UPDATE ON "ProposalRevision"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_proposal_revision"();

DROP TRIGGER IF EXISTS "ProposalAcceptance_commercial_workspace_guard" ON "ProposalAcceptance";
CREATE TRIGGER "ProposalAcceptance_commercial_workspace_guard"
BEFORE INSERT OR UPDATE ON "ProposalAcceptance"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_proposal_acceptance"();

DROP TRIGGER IF EXISTS "Order_commercial_workspace_guard" ON "Order";
CREATE TRIGGER "Order_commercial_workspace_guard"
BEFORE INSERT OR UPDATE ON "Order"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_order"();

DROP TRIGGER IF EXISTS "OrderItem_commercial_workspace_guard" ON "OrderItem";
CREATE TRIGGER "OrderItem_commercial_workspace_guard"
BEFORE INSERT OR UPDATE ON "OrderItem"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_order_item"();

DROP TRIGGER IF EXISTS "Payment_commercial_workspace_guard" ON "Payment";
CREATE TRIGGER "Payment_commercial_workspace_guard"
BEFORE INSERT OR UPDATE ON "Payment"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_payment"();

DROP TRIGGER IF EXISTS "Refund_commercial_workspace_guard" ON "Refund";
CREATE TRIGGER "Refund_commercial_workspace_guard"
BEFORE INSERT OR UPDATE ON "Refund"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_refund"();

DROP TRIGGER IF EXISTS "FinancialLedgerEvent_commercial_workspace_guard" ON "FinancialLedgerEvent";
CREATE TRIGGER "FinancialLedgerEvent_commercial_workspace_guard"
BEFORE INSERT OR UPDATE ON "FinancialLedgerEvent"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_financial_ledger_event"();

-- Derived-tenant child: only revisionId updates need guarding, so the trigger
-- is limited to that column and ordinary price/quantity edits keep their
-- current cost.
DROP TRIGGER IF EXISTS "ProposalItem_commercial_workspace_guard" ON "ProposalItem";
CREATE TRIGGER "ProposalItem_commercial_workspace_guard"
BEFORE UPDATE OF "revisionId" ON "ProposalItem"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_proposal_item"();

-- User is a tenant-owned parent too: moving a user would leave createdBy,
-- updatedBy, acceptedBy, recordedBy and actor references in the old Workspace.
-- The trigger is limited to workspaceId updates so ordinary profile/role/password
-- updates are unaffected.
CREATE OR REPLACE FUNCTION "commercial_guard_user_workspace_ownership"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM "commercial_assert_workspace_ownership_immutable"(OLD."workspaceId", NEW."workspaceId", 'User.workspaceId');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "User_commercial_workspace_ownership_guard" ON "User";
CREATE TRIGGER "User_commercial_workspace_ownership_guard"
BEFORE UPDATE OF "workspaceId" ON "User"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_user_workspace_ownership"();

-- Workspace.id is immutable because every Workspace foreign key in the schema
-- uses ON UPDATE CASCADE. Allowing a rename would make PostgreSQL rewrite every
-- tenant-owned workspaceId in one cascade; even though the child triggers above
-- would abort that statement, rejecting the root change explicitly prevents a
-- silent bypass if a future table forgets the ownership guard. It also keeps the
-- tenant boundary stable for existing rows without any data rewrite.
CREATE OR REPLACE FUNCTION "commercial_guard_workspace_identity"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id" THEN
    RAISE EXCEPTION 'commercial_workspace_ownership violated: %', 'Workspace.id'
      USING ERRCODE = '23503',
            HINT = 'Workspace.id is immutable: ON UPDATE CASCADE would move every tenant-owned row.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "Workspace_commercial_workspace_identity_guard" ON "Workspace";
CREATE TRIGGER "Workspace_commercial_workspace_identity_guard"
BEFORE UPDATE OF "id" ON "Workspace"
FOR EACH ROW EXECUTE FUNCTION "commercial_guard_workspace_identity"();
