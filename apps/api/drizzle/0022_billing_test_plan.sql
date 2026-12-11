-- Task 32: the server admin's test subscription (RAZORPAY_PLAN_TEST) gives Pro and is marked here.
ALTER TABLE "workspace_billing" ADD COLUMN "is_test" boolean DEFAULT false NOT NULL;
