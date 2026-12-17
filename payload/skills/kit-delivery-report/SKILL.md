---
name: kit-delivery-report
description: "Visual-capture and release-report rules for a finished change: which surfaces to capture, where to store the images, and what the delivery answer must list. Use for a finished feature or project handover that includes visual evidence or a release report, or when the user asks for screen captures or a release report."
---

# Delivery report and visual captures

For a finished project handover, or when the user asks for screen captures, a visual handoff, or a release report:

- Browser automation is allowed only because the user explicitly asked for it; the project's default no-automation rule applies otherwise.
- Default to 1-4 screen captures covering only the surfaces changed in the current commit.
- Add wide and mobile variants only when the change is responsive or the user asks for them.
- Capture a full-page image only when the user explicitly asks for one.
- Store them under `captures/<package.json version>/` with descriptive names such as `checkout-wide-payment.png` or `profile-mobile-receipt.png`.
- Keep the captures uncommitted. Add `captures/` to `.gitignore` when the project does not already ignore it.
- If the user asks for a versioned set, bump `package.json` version and use that version in the directory name.
- In the final answer, list the actual capture paths and what each shows. Never claim a capture exists unless the file was written.
- Do not add extra product behavior just to make a capture; capture what was requested and already implemented.
