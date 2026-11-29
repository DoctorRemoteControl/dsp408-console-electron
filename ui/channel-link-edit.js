"use strict";

const linkEditor = document.querySelector("#link-editor");
const linkSelection = document.querySelector("#link-selection");
const linkFields = linkSelection.querySelector("fieldset");
const linkChoices = document.querySelector("#link-choices");
const linkReviewButton = linkSelection.querySelector("button");
const linkPreviewSection = document.querySelector("#link-review");
const linkApplyButton = document.querySelector("#link-apply");
const linkCancelButton = document.querySelector("#link-cancel");
const linkResumeButton = document.querySelector("#link-resume");
const linkForgetButton = document.querySelector("#link-forget");
const linkStorageError = document.querySelector("#link-storage-error");
const linkStorageKey = "dsp408.channelLinkEdits";
let linkChoicesKey;
let reviewedLinkPlan;

function loadLinkPlans() {
  const plans = JSON.parse(localStorage.getItem(linkStorageKey) ?? "[]");
  if (!Array.isArray(plans) || plans.some(plan => !plan || typeof plan.endpoint !== "string" ||
      typeof plan.firmware !== "string" || !Array.isArray(plan.channels) ||
      !Array.isArray(plan.members) || plan.members.length < 2 ||
      !plan.members.every(index => Number.isInteger(index) && index >= 0 && index < 12) ||
      !["create", "dissolve"].includes(plan.operation))) throw new Error(translate("linkStorageError"));
  return plans;
}

function savedLinkPlansForConnect() {
  try {
    return loadLinkPlans();
  } catch {
    return [];
  }
}

function matchesLinkEndpoint(plan) {
  return plan?.endpoint === snapshot.linkEditEndpoint && plan?.firmware === snapshot.firmware;
}

function changeSavedLinkPlan(plan, keep) {
  try {
    const plans = loadLinkPlans();
    const index = plans.findIndex(existing => existing.endpoint === plan.endpoint && existing.firmware === plan.firmware);
    if (keep && index !== -1) throw new Error("A saved link plan already exists.");
    if (keep) plans.push(plan);
    else if (index !== -1 && JSON.stringify(plans[index]) === JSON.stringify(plan)) plans.splice(index, 1);
    if (plans.length) localStorage.setItem(linkStorageKey, JSON.stringify(plans));
    else localStorage.removeItem(linkStorageKey);
  } catch {
    throw new Error(translate("linkStorageError"));
  }
}

function canEditLinks() {
  return snapshot.phase === "connected" && Boolean(snapshot.linkEditEndpoint) &&
    typeof api?.planChannelLinkEdit === "function" && typeof api?.applyChannelLinkEdit === "function";
}

function linkControlsReady() {
  return canEditLinks() && settingsDialog.open && !activeCommand && !readError && !snapshot.awaitingFreshMeters;
}

function linkChannelName(index) {
  const { name = channelNames[index], label } = snapshotChannel(index) ?? {};
  return label && label !== name ? `${name} · ${label}` : name;
}

function renderLinkChoices(channel, candidates) {
  const key = JSON.stringify([snapshot.linkEditEndpoint, snapshot.firmware, channel?.index, channel?.linkGroup?.members,
    candidates.map(index => [index, linkChannelName(index)])]);
  if (key === linkChoicesKey) return;
  linkChoicesKey = key;
  reviewedLinkPlan = null;
  linkChoices.replaceChildren(...candidates.map(index => {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = String(index);
    label.append(checkbox, document.createTextNode(` ${linkChannelName(index)}`));
    return label;
  }));
}

function renderLinkEditor() {
  linkEditor.hidden = !canEditLinks();
  if (linkEditor.hidden || !settingsDialog.open) return;

  let saved;
  try {
    saved = loadLinkPlans().find(matchesLinkEndpoint);
    linkStorageError.hidden = true;
  } catch {
    linkStorageError.hidden = false;
  }
  if (saved) linkEditor.open = true;
  const ready = linkControlsReady() && linkStorageError.hidden;
  const channel = snapshotChannel(settingsIndex);
  const independent = channel?.linkGroup?.members.length === 1;
  const candidates = independent ? snapshot.channels.filter(other => other.index !== channel.index &&
    (other.index < 4) === (channel.index < 4) && other.linkGroup?.members.length === 1).map(other => other.index) : [];
  const available = channel?.linkGroup?.members.length > 1 || candidates.length > 0;
  renderLinkChoices(channel, candidates);
  const plan = saved ?? reviewedLinkPlan;
  linkSelection.hidden = !available || Boolean(plan);
  linkFields.disabled = !ready;
  setText(document.querySelector("#link-operation"), translate(independent ? "linkCreate" : "linkDissolve"));
  linkReviewButton.disabled = !ready || !available || (independent && !linkChoices.querySelector("input:checked"));
  linkPreviewSection.hidden = !plan;
  if (!plan) return;

  const variables = { owner: linkChannelName(plan.members[0]), members: plan.members.map(linkChannelName).join(", ") };
  setText(document.querySelector("#link-summary"), translate(plan.operation === "create" ? "linkCreateSummary" : "linkDissolveSummary", variables));
  const impact = plan.operation === "dissolve" ? "linkDissolveImpact" : Number.isInteger(plan.firTaps) ? "linkFirImpact"
    : miniMeter() ? "linkMiniImpact" : "linkCreateImpact";
  setText(document.querySelector("#link-impact"), translate(impact));
  setText(document.querySelector("#link-preset"), translate("linkPlanPreset", { slot: plan.activeSlot }));
  const budget = document.querySelector("#link-fir-taps");
  budget.hidden = !Number.isInteger(plan.firTaps);
  if (!budget.hidden) setText(budget, translate("linkFirBudget", { taps: plan.firTaps }));
  document.querySelector("#link-saved").hidden = !saved;
  linkApplyButton.hidden = linkCancelButton.hidden = Boolean(saved);
  linkResumeButton.hidden = linkForgetButton.hidden = !saved;
  linkApplyButton.disabled = !ready;
  linkCancelButton.disabled = Boolean(activeCommand);
  linkResumeButton.disabled = !ready || !snapshot.linkRecoveryAvailable;
  linkForgetButton.disabled = !ready;
}

linkSelection.addEventListener("change", renderLinkEditor);
linkSelection.addEventListener("submit", event => {
  event.preventDefault();
  if (linkSelection.hidden || linkReviewButton.disabled) return;
  const channel = snapshotChannel(settingsIndex);
  const create = channel.linkGroup.members.length === 1;
  const operation = create ? "create" : "dissolve";
  const selected = [channel.index, ...Array.from(linkChoices.querySelectorAll("input:checked"), field => Number(field.value))];
  const command = { kind: "linkReview", settings: true, label: "linkChecking", failure: "linkReviewFailed" };
  void runCommand(command, () => api.planChannelLinkEdit(operation, selected), plan => {
    if (settingsDialog.open && settingsIndex === channel.index && matchesLinkEndpoint(plan)) reviewedLinkPlan = plan;
  });
});

function applyReviewedLinkPlan(resume) {
  if (resume ? linkResumeButton.disabled : linkApplyButton.disabled) return;
  if (!linkControlsReady()) return;
  let saved;
  try {
    saved = loadLinkPlans().find(matchesLinkEndpoint);
  } catch {
    linkStorageError.hidden = false;
    return;
  }
  const plan = resume ? saved : !saved && reviewedLinkPlan;
  if (!plan) return;

  const command = { kind: "linkApply", settings: true, label: "linkApplying", failure: "linkApplyFailed" };
  void runCommand(command, async () => {
    if (!resume) changeSavedLinkPlan(plan, true);
    reviewedLinkPlan = null;
    resetConfigurationEdits();
    const latest = await api.applyChannelLinkEdit(plan, resume);
    changeSavedLinkPlan(plan, false);
    return latest;
  }, () => () => translate("linkVerified"));
}

linkApplyButton.addEventListener("click", () => applyReviewedLinkPlan(false));
linkResumeButton.addEventListener("click", () => applyReviewedLinkPlan(true));
linkCancelButton.addEventListener("click", () => {
  reviewedLinkPlan = null;
  renderLinkEditor();
  linkReviewButton.focus();
});
linkForgetButton.addEventListener("click", () => {
  try {
    const saved = loadLinkPlans().find(matchesLinkEndpoint);
    if (saved) changeSavedLinkPlan(saved, false);
    renderLinkEditor();
  } catch {
    linkStorageError.hidden = false;
  }
});
settingsDialog.addEventListener("close", () => {
  reviewedLinkPlan = null;
  linkChoicesKey = null;
  linkEditor.open = false;
});
