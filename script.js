(() => {
  const $ = (selector) => document.querySelector(selector);
  const manualForm = $("#manual-form");
  const voicePanel = $("#voice-assessment");
  const voiceQuestion = $("#voice-question");
  const voiceFeedback = $("#voice-feedback");
  const voiceOptions = $("#voice-options");
  const listenButton = $("#listen-button");
  const reportPanel = $("#report");
  const snapshotList = $("#snapshot-list");
  const guidanceLists = {
    doNow: $("#guidance-do-now"),
    avoid: $("#guidance-avoid"),
    monitor: $("#guidance-monitor"),
    emergency: $("#guidance-emergency")
  };
  const locationStatus = $("#location-status");
  const helpActionStatus = $("#help-action-status");
  const mapLinks = $("#map-links");
  const mapsSearch = $("#maps-search");
  const mapsDirections = $("#maps-directions");

  if (!(manualForm instanceof HTMLFormElement) ||
      !(voicePanel instanceof HTMLElement) ||
      !(voiceQuestion instanceof HTMLElement) ||
      !(voiceFeedback instanceof HTMLElement) ||
      !(voiceOptions instanceof HTMLElement) ||
      !(listenButton instanceof HTMLButtonElement) ||
      !(reportPanel instanceof HTMLElement) ||
      !(snapshotList instanceof HTMLElement) ||
      Object.values(guidanceLists).some((list) => !(list instanceof HTMLOListElement))) {
    throw new Error("LifeLink could not start because required page elements are missing.");
  }
  manualForm.noValidate = true;

  const answerLabels = {
    yes: "Yes",
    no: "No",
    unsure: "I’m not sure",
    suddenCollapse: "Sudden collapse",
    roadAccident: "Road accident",
    fallInjury: "Fall or injury",
    difficultyBreathing: "Difficulty breathing",
    seizure: "Seizure-like episode",
    chestPain: "Chest pain",
    other: "Other"
  };

  const followUpsByCause = {
    suddenCollapse: [{ key: "medicalCondition", label: "Do you know if they have a serious known medical condition?", reportLabel: "Known medical condition" }],
    roadAccident: [{ key: "roadHazard", label: "Is there an ongoing traffic hazard near them?", reportLabel: "Ongoing traffic hazard" }],
    fallInjury: [{ key: "fallInjury", label: "Do you suspect a head, neck, or back injury?", reportLabel: "Possible head, neck, or back injury" }],
    difficultyBreathing: [{ key: "breathingDifficulty", label: "Is the breathing difficulty severe or getting worse?", reportLabel: "Severe or worsening breathing difficulty" }],
    seizure: [{ key: "ongoingSeizure", label: "Are seizure-like movements still happening?", reportLabel: "Seizure-like movements ongoing" }],
    chestPain: [{ key: "chestPainOngoing", label: "Is the chest pain still happening or getting worse?", reportLabel: "Ongoing or worsening chest pain" }],
    other: [{ key: "otherDetails", label: "What else do you know about what happened?", reportLabel: "Additional incident details" }]
  };

  const baseQuestions = [
    { key: "sceneSafety", label: "Is the area safe to approach? Is there any danger nearby?", type: "binary" },
    { key: "consciousness", label: "Is the person conscious and responding?", type: "binary" },
    { key: "breathing", label: "Is the person breathing normally?", type: "binary" },
    { key: "cause", label: "What caused the sudden collapse?", type: "cause" },
    { key: "bleeding", label: "Is there severe bleeding?", type: "binary" }
  ];

  let currentLocation = null;
  let lastReport = null;
  let recognition = null;
  let recognizing = false;
  let recognitionTimeout = null;
  let recognitionResolved = false;
  let recognitionError = false;
  let voiceAnswers = {};
  let voiceQuestions = [];
  let voiceIndex = 0;

  function option(value, text) {
    const item = document.createElement("option");
    item.value = value;
    item.textContent = text;
    return item;
  }

  function renderManualFollowUp() {
    const cause = $("#cause-select");
    const container = $("#manual-follow-up");
    if (!(cause instanceof HTMLSelectElement) || !(container instanceof HTMLElement)) return;
    container.replaceChildren();
    const followUps = followUpsByCause[cause.value] || [];

    followUps.forEach((question) => {
      const label = document.createElement("label");
      label.className = "form-field";
      const title = document.createElement("span");
      title.textContent = question.label;
      const select = document.createElement("select");
      select.name = question.key;
      select.required = true;
      select.append(
        option("", "Choose an answer"),
        option("yes", question.key === "otherDetails" ? "I have details" : "Yes"),
        option("no", question.key === "otherDetails" ? "No additional details" : "No"),
        option("unsure", "I’m not sure / I can’t tell")
      );
      if (question.key === "otherDetails") {
        select.replaceChildren(option("", "Choose an answer"), option("yes", "I have details"), option("no", "No additional details"));
      }
      label.append(title, select);
      container.append(label);

      if (question.key === "otherDetails") {
        const details = document.createElement("label");
        details.className = "form-field details-field";
        details.hidden = true;
        const detailsLabel = document.createElement("span");
        detailsLabel.textContent = "What did you observe?";
        const input = document.createElement("input");
        input.name = "otherDetailsText";
        input.type = "text";
        input.maxLength = 180;
        input.placeholder = "Optional short description";
        details.append(detailsLabel, input);
        container.append(details);
        select.addEventListener("change", () => {
          details.hidden = select.value !== "yes";
          input.required = select.value === "yes";
          input.placeholder = input.required ? "Brief description (required)" : "Optional short description";
        });
      }
    });
  }

  function readManualAnswers() {
    const formData = new FormData(manualForm);
    const answers = {
      sceneSafety: String(formData.get("sceneSafety") || ""),
      consciousness: String(formData.get("consciousness") || ""),
      breathing: String(formData.get("breathing") || ""),
      cause: String(formData.get("cause") || ""),
      bleeding: String(formData.get("bleeding") || "")
    };
    const followUps = followUpsByCause[answers.cause] || [];
    followUps.forEach(({ key }) => {
      answers[key] = String(formData.get(key) || "");
    });
    const details = String(formData.get("otherDetailsText") || "").trim();
    if (details) answers.otherDetailsText = details;
    return answers;
  }

  function addSnapshotRow(label, value) {
    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");
    description.textContent = value;
    snapshotList.append(term, description);
  }

  function getGuidance(answers) {
    const guidance = { doNow: [], avoid: [], monitor: [], emergency: [] };
    const add = (section, text) => guidance[section].push(text);
    const suspectedInjury = ["roadAccident", "fallInjury"].includes(answers.cause) ||
      answers.fallInjury === "yes";
    const uncertain = [
      answers.sceneSafety, answers.consciousness, answers.breathing, answers.bleeding,
      answers.cause, answers.medicalCondition, answers.fallInjury, answers.roadHazard,
      answers.ongoingSeizure, answers.breathingDifficulty, answers.chestPainOngoing
    ].includes("unsure");
    const seizureScenario = answers.cause === "seizure" || answers.ongoingSeizure === "yes";
    const urgentBreathing = answers.breathing === "no" || answers.breathing === "unsure";

    if (answers.sceneSafety === "no" || answers.sceneSafety === "unsure") {
      add("doNow", answers.sceneSafety === "no"
        ? "Move to a safe place and keep others away from the hazard. Do not approach the person until it is safe."
        : "Stay back until you can confirm the scene is safe. Ask others to keep clear and report the hazard to responders.");
      add("avoid", "Do not enter traffic, fire, electrical, or another unsafe area, even to reach the person.");
      add("emergency", "Call 112 from a safe place and explain the hazard and the person’s condition.");
    }

    if (answers.sceneSafety === "yes" && answers.consciousness === "yes") {
      add("doNow", "Stay with the person if it is safe. Reassure them and let them rest in the position they find most comfortable.");
      if (!seizureScenario) {
        add("avoid", "Do not give food, drink, or medicine, and do not move them unnecessarily.");
      }
      add("monitor", "Keep checking that they remain responsive and are breathing normally. Watch for worsening symptoms.");
    } else if (answers.sceneSafety === "yes" && answers.consciousness === "no" && answers.breathing === "yes") {
      add("doNow", "Call 112 or ask a specific person to call; use speakerphone. If there is no suspected injury, place them on their side in a recovery position. If injury is possible, avoid moving them and get dispatcher guidance.");
      add("avoid", "Do not leave them alone, give anything by mouth, or move them if a head, neck, or back injury may have happened.");
      add("monitor", "Watch their breathing and responsiveness continuously. If breathing becomes abnormal or stops, tell the dispatcher immediately.");
      add("emergency", "An unresponsive person needs urgent emergency help. Call 112 now and follow the dispatcher’s instructions.");
    } else if (answers.sceneSafety === "yes" && answers.consciousness === "no" && answers.breathing === "no") {
      add("doNow", "Call 112 now, put the phone on speaker, and follow the dispatcher’s CPR instructions. If you can, ask someone to bring an AED and follow its voice prompts. Start CPR if you are trained or the dispatcher guides you.");
      add("avoid", "Do not delay the emergency call, dispatcher-guided CPR, or use of an available AED to finish this assessment.");
      add("monitor", "Keep following dispatcher and AED instructions until help takes over. Tell the dispatcher about any change in breathing or responsiveness.");
      add("emergency", "Not breathing normally while unresponsive is an immediate emergency: call 112 on speaker now.");
    } else if (answers.sceneSafety === "yes" && answers.consciousness === "no" && answers.breathing === "unsure") {
      add("doNow", "Call 112 now and use speakerphone. Tell the dispatcher you cannot confirm normal breathing and follow their instructions; ask someone to bring an AED if available.");
      add("avoid", "Do not assume the breathing is normal. Do not delay the call while trying to complete other tasks.");
      add("monitor", "Keep watching for normal breathing and any response. Report changes to the dispatcher immediately.");
      add("emergency", "If someone is unresponsive and you are unsure about normal breathing, treat it as urgent and call 112 now for immediate guidance.");
    } else if (answers.sceneSafety === "yes" && urgentBreathing) {
      add("doNow", "Get urgent help. If the person is unresponsive, call 112 on speaker and follow the dispatcher’s instructions; ask someone to bring an AED if available.");
      add("avoid", "Do not dismiss abnormal or uncertain breathing, or attempt actions you are not trained to do without dispatcher guidance.");
      add("monitor", "Stay with them if safe and watch their responsiveness and breathing for any change.");
      add("emergency", "Call 112 now for breathing that is not normal or cannot be confirmed as normal. Actual dispatcher instructions take priority.");
    }

    if (answers.bleeding === "yes" && answers.sceneSafety === "yes") {
      add("doNow", "If safe, press firmly and continuously on the bleeding wound with a clean cloth or dressing. If blood comes through, keep pressure on and add another cloth on top.");
      add("avoid", "Do not repeatedly lift the cloth to check. Do not remove an object embedded in the wound; press around it and tell the dispatcher.");
      add("monitor", "Watch the person’s responsiveness and whether bleeding continues. Tell the dispatcher if it is not controlled or the person worsens.");
      add("emergency", "Severe bleeding needs urgent help. Call 112 now; keep pressure on the wound while help is arranged if safe.");
    } else if (answers.bleeding === "unsure" && answers.sceneSafety === "yes") {
      add("doNow", "If you can safely see bleeding, apply firm continuous pressure with a clean cloth or dressing while getting urgent help.");
      add("monitor", "Observe for visible bleeding and changes in responsiveness; tell the dispatcher what you can and cannot confirm.");
    }

    if (suspectedInjury && answers.sceneSafety === "yes") {
      add("doNow", "For a road accident or possible injury, keep the person still and comfortable. Move them only if staying there presents immediate danger.");
      add("avoid", "Avoid unnecessary movement, twisting, or straightening the head, neck, or back. Do not put yourself in traffic.");
      add("monitor", "Watch responsiveness and breathing without moving them; note what happened and any changes for responders.");
      if (answers.roadHazard === "yes") {
        add("doNow", "Stay out of the roadway and ask someone in a safe place to warn others or guide responders.");
      }
    }

    if (seizureScenario && answers.sceneSafety === "yes") {
      add("doNow", "Protect them from nearby hazards: move hard or sharp objects away if safe, cushion the head with something soft if you can, and note when the seizure-like movements start and stop.");
      add("avoid", "Do not hold the person down and do not put anything in their mouth. Do not give food, drink, or medicine during the episode.");
      add("monitor", "Watch the person’s breathing and how they respond when the movements stop. Tell responders how long it lasted and whether it happens again.");
      add("emergency", "Call 112 for a first known seizure, seizure-like movements that continue or happen again, injury, breathing trouble, or if the person does not regain responsiveness. If unsure or concerned, call.");
    }

    if (answers.cause === "unsure" || answers.cause === "" || uncertain) {
      add("doNow", "Do not guess at the cause. Share only what you observed; if the scene is safe, stay nearby and keep checking responsiveness and breathing.");
      add("avoid", "Do not assume an uncertain answer means there is no problem or that the person is okay.");
      add("monitor", "Recheck responsiveness and breathing. Tell emergency professionals which details are uncertain and report any change promptly.");
      if (urgentBreathing || answers.consciousness !== "yes" || answers.bleeding !== "no") {
        add("emergency", "Because one or more important details are uncertain, call 112 now and describe exactly what you can observe.");
      }
    }

    if (answers.medicalCondition === "yes") {
      add("monitor", "If known, share the person’s medical condition and any information they or a companion provide with responders.");
    }
    if (answers.breathingDifficulty === "yes" || answers.chestPainOngoing === "yes") {
      add("doNow", "Keep the person at rest in a comfortable position and arrange urgent professional assessment.");
      add("avoid", "Do not give food, drink, or medicine unless an emergency professional instructs you.");
      add("emergency", "Call 112 now for severe or worsening breathing difficulty or ongoing chest pain.");
    }
    if (!guidance.doNow.length) {
      add("doNow", "Stay with the person if safe, reassure them, and arrange professional help if you are concerned.");
    }
    if (!guidance.avoid.length) {
      add("avoid", "Avoid unnecessary movement and do not give food, drink, or medicine unless a qualified professional instructs you.");
    }
    if (!guidance.monitor.length) {
      add("monitor", answers.sceneSafety === "no" || answers.sceneSafety === "unsure"
        ? "From a safe place, observe only if you can do so without approaching the hazard; update emergency services if anything changes."
        : "Keep observing responsiveness and breathing. Get urgent help if either changes or you become concerned.");
    }
    if (!guidance.emergency.length) {
      add("emergency", "Call 112 if the person is seriously unwell, worsens, or you are concerned. Give the dispatcher your location and observed facts.");
    }
    if (guidance.emergency.length > 1) {
      const concerns = [];
      if (answers.sceneSafety === "no" || answers.sceneSafety === "unsure") concerns.push("the nearby hazard");
      if (answers.consciousness === "no") concerns.push("unresponsiveness");
      if (answers.breathing === "no") concerns.push("breathing that is not normal");
      if (answers.breathing === "unsure") concerns.push("breathing you cannot confirm as normal");
      if (answers.bleeding === "yes") concerns.push("severe bleeding");
      else if (answers.bleeding === "unsure") concerns.push("bleeding you cannot confirm");
      if (seizureScenario) concerns.push("the seizure-like episode, including whether it continues or happens again");
      if (suspectedInjury) concerns.push("the possible road or other injury");
      if (answers.breathingDifficulty === "yes" || answers.breathingDifficulty === "unsure") concerns.push("the breathing difficulty");
      if (answers.chestPainOngoing === "yes" || answers.chestPainOngoing === "unsure") concerns.push("the chest pain");
      if (uncertain) concerns.push("any important details you cannot confirm");
      const safePlace = answers.sceneSafety === "no" || answers.sceneSafety === "unsure";
      const detail = concerns.length ? `Tell the dispatcher about ${[...new Set(concerns)].join(", ")}.` : "Describe what you observed.";
      guidance.emergency.splice(0, guidance.emergency.length,
        `Call 112 now if not already done${safePlace ? " from a safe place" : ""}. ${detail} Use speakerphone if you need to help, and follow the dispatcher’s instructions.`);
    }
    const priority = (text) => {
      if (text.startsWith("Move to a safe place") || text.startsWith("Stay back until")) return 0;
      if (text.includes("not breathing normally") || text.includes("cannot confirm normal breathing") ||
          text.startsWith("Call 112 now, put the phone") ||
          text.startsWith("Call 112 now and use speakerphone") ||
          text.startsWith("Call 112 or ask a specific person") ||
          text.startsWith("Get urgent help.")) return 1;
      if (text.startsWith("If safe, press firmly") || text.startsWith("If you can safely see bleeding")) return 2;
      if (text.startsWith("Protect them from nearby hazards")) return 3;
      if (text.startsWith("For a road accident")) return 4;
      if (text.startsWith("Stay with the person if it is safe")) return 5;
      if (text.startsWith("Do not guess at the cause")) return 6;
      return 7;
    };
    guidance.doNow = guidance.doNow
      .map((text, index) => ({ text, index, priority: priority(text) }))
      .sort((left, right) => left.priority - right.priority || left.index - right.index)
      .map(({ text }) => text);
    return guidance;
  }

  function locationDescription() {
    const reportLocation = lastReport?.location;
    return reportLocation
      ? `${reportLocation.latitude.toFixed(5)}, ${reportLocation.longitude.toFixed(5)} (accuracy about ${Math.round(reportLocation.accuracy)} m)`
      : "Not shared";
  }

  function createReport(answers) {
    lastReport = {
      answers: { ...answers },
      timestamp: new Date(),
      location: currentLocation ? { ...currentLocation } : null,
      guidance: getGuidance(answers)
    };
    renderReport();
  }

  function renderReport(navigate = true) {
    if (!lastReport) return;
    const { answers } = lastReport;
    snapshotList.replaceChildren();
    Object.values(guidanceLists).forEach((list) => list.replaceChildren());

    addSnapshotRow("Scene safety", answerLabels[answers.sceneSafety] || "Not recorded");
    addSnapshotRow("Consciousness", answerLabels[answers.consciousness] || "Not recorded");
    addSnapshotRow("Breathing normally", answerLabels[answers.breathing] || "Not recorded");
    addSnapshotRow("Incident / cause", answerLabels[answers.cause] || "Not recorded");
    addSnapshotRow("Severe bleeding", answerLabels[answers.bleeding] || "Not recorded");

    (followUpsByCause[answers.cause] || []).forEach(({ key, reportLabel, label }) => {
      let value = answerLabels[answers[key]] || "Not recorded";
      if (key === "otherDetails" && answers[key] === "yes" && answers.otherDetailsText) {
        value = answers.otherDetailsText;
      }
      addSnapshotRow(reportLabel || label, value);
    });
    addSnapshotRow("Location", lastReport.location
      ? `${lastReport.location.latitude.toFixed(5)}, ${lastReport.location.longitude.toFixed(5)} (accuracy about ${Math.round(lastReport.location.accuracy)} m)`
      : "Not shared");
    $("#report-timestamp").textContent = lastReport.timestamp.toLocaleString();
    Object.entries(lastReport.guidance).forEach(([section, items]) => {
      const list = guidanceLists[section];
      items.forEach((guidanceItem) => {
        const item = document.createElement("li");
        item.textContent = guidanceItem;
        list.append(item);
      });
    });
    updateReportActionAvailability();
    if (navigate) setView("report");
  }

  function reportText() {
    if (!lastReport) return "";
    const { answers, timestamp, guidance } = lastReport;
    const rows = [
      "LifeLink 2.0 — Emergency Snapshot & Summary",
      `Timestamp: ${timestamp.toLocaleString()}`,
      `Scene safety: ${answerLabels[answers.sceneSafety] || "Not recorded"}`,
      `Consciousness: ${answerLabels[answers.consciousness] || "Not recorded"}`,
      `Breathing normally: ${answerLabels[answers.breathing] || "Not recorded"}`,
      `Incident / cause: ${answerLabels[answers.cause] || "Not recorded"}`,
      `Severe bleeding: ${answerLabels[answers.bleeding] || "Not recorded"}`
    ];
    (followUpsByCause[answers.cause] || []).forEach(({ key, reportLabel, label }) => {
      rows.push(`${reportLabel || label}: ${answers[key] === "yes" && answers.otherDetailsText ? answers.otherDetailsText : answerLabels[answers[key]] || "Not recorded"}`);
    });
    rows.push(`Location: ${locationDescription()}`);
    [
      ["What You Can Do Now", guidance.doNow],
      ["What to Avoid", guidance.avoid],
      ["What to Monitor", guidance.monitor],
      ["Emergency Help", guidance.emergency]
    ].forEach(([heading, items]) => rows.push("", `${heading}:`, ...items.map((item, index) => `${index + 1}. ${item}`)));
    rows.push("", "General bystander guidance only; not a diagnosis. This content has not been medically reviewed. Actual emergency dispatcher instructions take priority.");
    return rows.join("\n");
  }

  function voiceQuestionQueue(answers) {
    return [
      ...baseQuestions,
      ...(followUpsByCause[answers.cause] || []).map((question) => ({ ...question, type: "followUp" }))
    ];
  }

  function speak(text) {
    if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-IN";
    window.speechSynthesis.speak(utterance);
  }

  function currentVoicePrompt() {
    return voiceQuestions[voiceIndex];
  }

  function renderVoiceQuestion(message = "") {
    const question = currentVoicePrompt();
    if (!question) {
      createReport(voiceAnswers);
      voicePanel.hidden = true;
      return;
    }
    voiceQuestion.textContent = question.label;
    voiceFeedback.textContent = message;
    voiceOptions.replaceChildren();
    const values = question.type === "cause"
      ? ["suddenCollapse", "roadAccident", "fallInjury", "difficultyBreathing", "seizure", "chestPain", "other", "unsure"]
      : question.key === "otherDetails"
        ? ["details", "no", "unsure"]
        : ["yes", "no", "unsure"];
    values.forEach((value) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "answer-option";
      button.textContent = question.key === "otherDetails"
        ? ({ details: "I have details", no: "No additional details", unsure: "I’m not sure" })[value]
        : answerLabels[value];
      button.addEventListener("click", () => {
        if (question.key === "otherDetails" && value === "details") {
          showVoiceDetailsInput();
        } else {
          submitVoiceAnswer(value);
        }
      });
      voiceOptions.append(button);
    });
    speak(question.label);
  }

  function showVoiceDetailsInput() {
    voiceFeedback.textContent = "Type a short description, then save it to the report.";
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 180;
    input.placeholder = "Brief description (optional)";
    input.setAttribute("aria-label", "Brief incident details");
    input.className = "voice-details-input";
    const save = document.createElement("button");
    save.type = "button";
    save.className = "answer-option";
    save.textContent = "Save details";
    save.addEventListener("click", () => {
      const details = input.value.trim();
      if (!details) {
        voiceFeedback.textContent = "Enter a short description, or choose “I’m not sure” or “No additional details.”";
        input.focus();
        return;
      }
      voiceAnswers.otherDetailsText = details;
      submitVoiceAnswer("yes");
    });
    voiceOptions.append(input, save);
    input.focus();
  }

  function startVoiceAssessment() {
    voiceAnswers = {};
    voiceQuestions = [...baseQuestions];
    voiceIndex = 0;
    setView("voice");
    renderVoiceQuestion(recognition
      ? ""
      : "Speech recognition is not supported in this browser. You can answer using the buttons below.");
  }

  function submitVoiceAnswer(value, heardMessage = "") {
    const question = currentVoicePrompt();
    if (!question) return;
    voiceAnswers[question.key] = value;
    voiceIndex += 1;
    if (question.key === "bleeding") voiceQuestions = voiceQuestionQueue(voiceAnswers);

    if (question.key === "sceneSafety" && value === "no") {
      renderVoiceQuestion("Keep your distance from the hazard. I’ll finish gathering the assessment details.");
      return;
    }
    const acknowledgement = value === "unsure"
      ? "Recorded as uncertain, not as yes or no."
      : value === "unknown"
        ? "Cause recorded as unknown; no cause-specific assumption will be made."
        : "";
    const responseMessage = [heardMessage, acknowledgement].filter(Boolean).join(" ");
    if (voiceIndex >= voiceQuestions.length) {
      renderVoiceQuestion(responseMessage);
      return;
    }
    renderVoiceQuestion(responseMessage);
  }

  function normalizeSpeech(transcript, question) {
    const text = transcript.toLowerCase().replace(/[’‘]/g, "'").replace(/[.,!?]/g, " ").replace(/\s+/g, " ").trim();
    if (/\b(repeat(?: that)?|say that again|could you repeat|please repeat|pardon)\b/.test(text)) return "repeat";
    if (/\b(i am not sure|i'm not sure|not sure|unsure|i don't know|i do not know|dont know|no idea|maybe|probably|possibly|i think|i don't think|not certain|hard to tell|can't tell|cannot tell|i cannot tell|uncertain)\b/.test(text)) return "unsure";
    if (question.type === "cause") {
      if (/\b(seizure|convulsion|fit)\b/.test(text)) return "seizure";
      if (/\b(fall|fell|slipped|stairs|injury|injured)\b/.test(text)) return "fallInjury";
      if (/\b(road|traffic|car|bike|vehicle|crash|accident)\b/.test(text)) return "roadAccident";
      if (/\b(breath|breathing|breathless|short of breath)\b/.test(text)) return "difficultyBreathing";
      if (/\b(chest pain|pain in (my |their )?chest)\b/.test(text)) return "chestPain";
      if (/\b(collapse|collapsed|faint|fainted|passed out)\b/.test(text)) return "suddenCollapse";
      if (/^(something else|other)\b/.test(text)) return "other";
      if (/^(yes|no)\b/.test(text)) return "unsure";
      return "unrecognized";
    }
    if (question.key === "breathing" &&
        /\b(not breathing(?: normally)?|no normal breathing|gasping|only gasping|breathing abnormally|abnormal breathing|irregular breathing)\b/.test(text)) {
      return "no";
    }
    if (question.key === "consciousness" &&
        /\b(unconscious|not responding|not responsive|won't wake|will not wake|not awake)\b/.test(text)) {
      return "no";
    }
    if (question.key === "bleeding" &&
        /\b(severe bleeding|bleeding heavily|bleeding a lot|lots of blood)\b/.test(text)) {
      return "yes";
    }
    if (question.key === "sceneSafety" &&
        /\b(unsafe|not safe|danger nearby|there is danger|traffic hazard|fire nearby)\b/.test(text)) {
      return "no";
    }
    if (/^(yes|yeah|yep|yup|sure|correct|affirmative)\b/.test(text)) return "yes";
    if (/^(no|nope|nah|negative)\b/.test(text)) return "no";
    if (question.key === "breathing" &&
        /\b(breathing normally|breathing is normal|normal breathing|breathing okay|breathing fine)\b/.test(text)) {
      return "yes";
    }
    if (question.key === "consciousness" && /\b(awake|conscious|responding)\b/.test(text)) return "yes";
    if (question.key === "bleeding" && /\b(no bleeding|not bleeding|bleeding has stopped)\b/.test(text)) return "no";
    if (question.key === "sceneSafety" && /\b(scene is safe|area is safe|it is safe|it's safe)\b/.test(text)) return "yes";
    if (/\b(not happening|not continuing|has stopped|no longer)\b/.test(text)) return "no";
    return "unrecognized";
  }

  function handleSpeech(transcript) {
    const question = currentVoicePrompt();
    if (!question) return;
    const heardMessage = `I heard: ${transcript.trim()}`;
    const answer = normalizeSpeech(transcript, question);
    if (answer === "repeat") {
      renderVoiceQuestion(`${heardMessage}. Of course. Repeating the question.`);
    } else if (answer === "unrecognized") {
      if (question.key === "otherDetails" && transcript.trim()) {
        voiceAnswers.otherDetailsText = transcript.trim().slice(0, 180);
        submitVoiceAnswer("yes", heardMessage);
      } else {
        voiceFeedback.textContent = `${heardMessage}. I couldn’t match that to an answer. Please try again or choose a button.`;
      }
    } else {
      submitVoiceAnswer(answer, heardMessage);
    }
  }

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SpeechRecognition) {
    recognition = new SpeechRecognition();
    recognition.lang = "en-IN";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.addEventListener("result", (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      if (!transcript) return;
      recognitionResolved = true;
      if (recognitionTimeout) window.clearTimeout(recognitionTimeout);
      recognitionTimeout = null;
      handleSpeech(transcript);
    });
    recognition.addEventListener("error", (event) => {
      recognitionError = true;
      recognitionResolved = true;
      if (recognitionTimeout) window.clearTimeout(recognitionTimeout);
      recognitionTimeout = null;
      const messages = {
        "not-allowed": "Microphone access was denied. Allow microphone access in browser settings, or choose an answer below.",
        "service-not-allowed": "The browser blocked speech recognition. Check microphone permissions, or choose an answer below.",
        "audio-capture": "No microphone was available. Connect or enable a microphone, or choose an answer below.",
        "no-speech": "No speech was detected. Tap to try again, or choose an answer below.",
        "network": "Speech recognition could not connect. Check your connection and try again, or choose an answer below.",
        "aborted": "Voice input was stopped. Tap to try again, or choose an answer below."
      };
      voiceFeedback.textContent = messages[event.error] ||
        "Voice input failed. Tap to try again, or choose an answer below.";
    });
    recognition.addEventListener("end", () => {
      if (recognitionTimeout) window.clearTimeout(recognitionTimeout);
      recognitionTimeout = null;
      recognizing = false;
      listenButton.disabled = false;
      listenButton.innerHTML = "<span aria-hidden=\"true\">●</span> Tap to speak";
      if (!recognitionResolved && !recognitionError) {
        voiceFeedback.textContent = "No speech was captured. Tap to try again, or choose an answer below.";
      }
    });
  } else {
    listenButton.disabled = true;
    listenButton.textContent = "Voice unavailable — choose below";
  }

  function explainLocationError(error) {
    const messages = {
      1: "Location permission was denied. You can enter an area or continue without sharing location.",
      2: "Your location could not be determined. Try again or enter an area.",
      3: "Location request timed out. Try again or enter an area."
    };
    return messages[error.code] || "Location could not be accessed. You can enter an area instead.";
  }

  function updateMapLinks() {
    if (!(mapLinks instanceof HTMLElement) || !(mapsSearch instanceof HTMLAnchorElement) ||
        !(mapsDirections instanceof HTMLAnchorElement)) return;
    const area = $("#area-input");
    const query = currentLocation
      ? `hospitals near ${currentLocation.latitude.toFixed(5)},${currentLocation.longitude.toFixed(5)}`
      : area instanceof HTMLInputElement && area.value.trim()
        ? `hospitals near ${area.value.trim()}`
        : "hospitals near me";
    const searchUrl = new URL("https://www.google.com/maps/search/");
    searchUrl.searchParams.set("api", "1");
    searchUrl.searchParams.set("query", query);
    const directionsUrl = new URL("https://www.google.com/maps/dir/");
    directionsUrl.searchParams.set("api", "1");
    if (currentLocation) {
      directionsUrl.searchParams.set("destination", `hospitals near ${currentLocation.latitude.toFixed(5)},${currentLocation.longitude.toFixed(5)}`);
      directionsUrl.searchParams.set("travelmode", "driving");
      directionsUrl.searchParams.set("origin", "Current Location");
    } else {
      directionsUrl.searchParams.set("destination", query);
    }
    mapsSearch.href = searchUrl.toString();
    mapsDirections.href = directionsUrl.toString();
    mapLinks.hidden = false;
  }

  function requestLocation(statusElement) {
    requestLocationWithFreshness(statusElement, false);
  }

  function requestLocationWithFreshness(statusElement, refresh) {
    currentLocation = null;
    if (lastReport) {
      lastReport.location = null;
      renderReport(false);
    }
    if (mapLinks instanceof HTMLElement) mapLinks.hidden = true;
    mapsSearch?.removeAttribute("href");
    mapsDirections?.removeAttribute("href");
    if (!navigator.geolocation) {
      statusElement.textContent = "This browser does not support location. Enter an area or address to search Google Maps.";
      return;
    }
    statusElement.textContent = refresh
      ? "Refreshing your location. Your browser may ask for permission…"
      : "Requesting your permission to access location…";
    navigator.geolocation.getCurrentPosition(
      (position) => {
        currentLocation = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy
        };
        statusElement.textContent = `Current location: ${currentLocation.latitude.toFixed(5)}, ${currentLocation.longitude.toFixed(5)} (accuracy about ${Math.round(currentLocation.accuracy)} m).`;
        updateMapLinks();
        if (lastReport) {
          lastReport.location = { ...currentLocation };
          renderReport(false);
        }
      },
      (error) => {
        statusElement.textContent = `${explainLocationError(error)} Enter a location or address below to continue.`;
      },
      { enableHighAccuracy: refresh, timeout: 10000, maximumAge: refresh ? 0 : 60000 }
    );
  }

  function updateReportActionAvailability() {
    const hasReport = Boolean(lastReport);
    ["#copy-report", "#share-report"].forEach((selector) => {
      const button = $(selector);
      if (button instanceof HTMLButtonElement) button.disabled = !hasReport;
    });
    if (helpActionStatus instanceof HTMLElement) {
      helpActionStatus.textContent = hasReport ? "" : "Complete an emergency assessment to create a report to copy or share.";
    }
  }

  function copyText(text, successMessage, errorMessage, statusElement) {
    if (!navigator.clipboard) {
      statusElement.textContent = "Clipboard access is unavailable. You can select and copy the displayed information.";
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => { statusElement.textContent = successMessage; },
      () => { statusElement.textContent = errorMessage; }
    );
  }

  function shareOrCopy(text, successMessage, errorMessage, statusElement) {
    if (navigator.share) {
      navigator.share({ title: "LifeLink 2.0", text }).then(
        () => { statusElement.textContent = successMessage; },
        (error) => {
          if (error.name !== "AbortError") statusElement.textContent = errorMessage;
        }
      );
      return;
    }
    copyText(text, successMessage, errorMessage, statusElement);
  }

  $("#cause-select")?.addEventListener("change", renderManualFollowUp);
  document.querySelectorAll(".answer-fieldset").forEach((group) => {
    const key = group.dataset.answerGroup;
    const input = group.querySelector(`input[name="${key}"]`);
    group.querySelectorAll(".manual-answer").forEach((button) => {
      button.addEventListener("click", () => {
        group.querySelectorAll(".manual-answer").forEach((answerButton) => {
          const selected = answerButton === button;
          answerButton.classList.toggle("is-selected", selected);
          answerButton.setAttribute("aria-pressed", String(selected));
        });
        if (input instanceof HTMLInputElement) input.value = button.dataset.value || "";
        group.classList.remove("needs-answer");
        const error = $("#form-error");
        if (error) error.textContent = "";
      });
    });
  });
  manualForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const error = $("#form-error");
    const unanswered = [...document.querySelectorAll(".answer-fieldset")].filter((group) => {
      const key = group.dataset.answerGroup;
      const input = group.querySelector(`input[name="${key}"]`);
      const missing = !(input instanceof HTMLInputElement) || !input.value;
      group.classList.toggle("needs-answer", missing);
      return missing;
    });
    const missingField = manualForm.querySelector("select[required]:invalid, input[required]:invalid");
    if (unanswered.length || missingField) {
      if (error) error.textContent = "Please answer each question. Choose “I’m not sure” if you cannot tell.";
      return;
    }
    if (error) error.textContent = "";
    createReport(readManualAnswers());
  });
  function showAssessment(mode) {
    manualForm.reset();
    document.querySelectorAll(".answer-fieldset").forEach((group) => {
      group.classList.remove("needs-answer");
      group.querySelectorAll(".manual-answer").forEach((button) => {
        button.classList.remove("is-selected");
        button.setAttribute("aria-pressed", "false");
      });
    });
    renderManualFollowUp();
    if (mode === "voice") startVoiceAssessment();
    else {
      setView("assessment");
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      if (recognition && recognizing) recognition.abort();
    }
  }

  const validViews = ["home", "assessment", "voice", "report", "help", "first-aid", "contacts", "safety", "more"];
  const screenNavigation = document.querySelectorAll(".app-screen[data-screen]");
  const bottomNavItems = document.querySelectorAll(".bottom-nav-item[data-view-target]");
  const footer = document.querySelector(".footer");
  let helpReturnView = "home";

  function setHelpBackDestination(view) {
    helpReturnView = view === "report" && lastReport ? "report" : "home";
    const backButton = $("#help-back");
    if (backButton instanceof HTMLButtonElement) {
      backButton.textContent = helpReturnView === "report" ? "← Back to Snapshot" : "← Back to Home";
    }
    updateReportActionAvailability();
  }

  function navigationSection(view) {
    if (view === "voice" || view === "report") return "assessment";
    if (["first-aid", "contacts", "safety"].includes(view)) return "more";
    return view;
  }

  function applyView(view) {
    const activeView = validViews.includes(view) ? view : "home";
    screenNavigation.forEach((screen) => {
      screen.hidden = screen.dataset.screen !== activeView;
    });
    voicePanel.hidden = activeView !== "voice";
    reportPanel.hidden = activeView !== "report";
    if (activeView === "help") updateReportActionAvailability();
    if (footer instanceof HTMLElement) footer.hidden = activeView !== "home";
    bottomNavItems.forEach((item) => {
      if (item.dataset.viewTarget === navigationSection(activeView)) {
        item.setAttribute("aria-current", "page");
      } else {
        item.removeAttribute("aria-current");
      }
    });
    if (activeView === "home" || activeView === "report") {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      if (recognition && recognizing) recognition.abort();
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function setView(view, replace = false) {
    const activeView = validViews.includes(view) ? view : "home";
    const url = new URL(window.location.href);
    url.hash = "";
    if (activeView === "home") url.searchParams.delete("view");
    else url.searchParams.set("view", activeView);
    if (replace) window.history.replaceState({ view: activeView }, "", url);
    else if (url.href !== window.location.href) window.history.pushState({ view }, "", url);
    applyView(activeView);
  }

  function returnHome() {
    setView("home");
  }

  $("#return-home-from-report")?.addEventListener("click", returnHome);
  $("#seek-help-from-report")?.addEventListener("click", () => {
    setHelpBackDestination("report");
    setView("help");
  });
  $("#help-back")?.addEventListener("click", () => {
    setView(helpReturnView);
  });

  $("#start-manual")?.addEventListener("click", (event) => {
    event.preventDefault();
    showAssessment("manual");
  });
  $("#start-voice")?.addEventListener("click", () => showAssessment("voice"));
  $("#switch-to-voice")?.addEventListener("click", () => showAssessment("voice"));
  $("#switch-to-manual")?.addEventListener("click", () => showAssessment("manual"));
  document.querySelectorAll("[data-return-home]").forEach((button) => button.addEventListener("click", returnHome));
  document.querySelectorAll("[data-view-target]").forEach((button) => {
    button.addEventListener("click", () => {
      const target = button.dataset.viewTarget;
      if (target === "assessment") showAssessment("manual");
      else if (target) {
        if (target === "help") setHelpBackDestination("home");
        setView(target);
      }
    });
  });
  $("#close-voice")?.addEventListener("click", () => {
    returnHome();
  });
  $("#repeat-button")?.addEventListener("click", () => renderVoiceQuestion("Repeating the question."));
  listenButton.addEventListener("click", () => {
    if (!recognition || recognizing) return;
    recognitionResolved = false;
    recognitionError = false;
    recognizing = true;
    try {
      voiceFeedback.textContent = "Listening…";
      listenButton.disabled = true;
      listenButton.textContent = "Listening…";
      recognition.start();
      recognitionTimeout = window.setTimeout(() => {
        if (!recognizing || recognitionResolved) return;
        recognitionResolved = true;
        voiceFeedback.textContent = "Listening timed out. Tap to try again, or choose an answer below.";
        try {
          recognition.stop();
        } catch (error) {
          recognizing = false;
          listenButton.disabled = false;
          listenButton.innerHTML = "<span aria-hidden=\"true\">●</span> Tap to speak";
        }
      }, 12000);
    } catch (error) {
      recognizing = false;
      if (recognitionTimeout) window.clearTimeout(recognitionTimeout);
      recognitionTimeout = null;
      voiceFeedback.textContent = "Voice input could not start. Choose an answer below or try again.";
      listenButton.disabled = false;
      listenButton.innerHTML = "<span aria-hidden=\"true\">●</span> Tap to speak";
    }
  });

  $("#get-location")?.addEventListener("click", () => {
    if (locationStatus instanceof HTMLElement) requestLocation(locationStatus);
  });
  $("#refresh-location")?.addEventListener("click", () => {
    if (locationStatus instanceof HTMLElement) requestLocationWithFreshness(locationStatus, true);
  });
  $("#hospital-search")?.addEventListener("click", () => {
    const area = $("#area-input");
    const enteredArea = area instanceof HTMLInputElement ? area.value.trim() : "";
    if (!currentLocation && !enteredArea) {
      if (locationStatus instanceof HTMLElement) {
        locationStatus.textContent = "Location permission is not available. Enter an area or address before seeking nearby help.";
      }
      if (area instanceof HTMLInputElement) area.focus();
      return;
    }
    updateMapLinks();
    window.open(mapsSearch.href, "_blank", "noopener,noreferrer");
  });
  $("#area-input")?.addEventListener("input", () => {
    const area = $("#area-input");
    if (area instanceof HTMLInputElement && !currentLocation) {
      if (area.value.trim()) {
        if (locationStatus instanceof HTMLElement) locationStatus.textContent = `Entered location: ${area.value.trim()}.`;
        if (mapLinks instanceof HTMLElement && !mapLinks.hidden) updateMapLinks();
      } else if (locationStatus instanceof HTMLElement) {
        locationStatus.textContent = "Location is not accessed unless you request it. Enter an area or choose Use My Location.";
      }
    }
  });
  $("#share-location")?.addEventListener("click", () => {
    if (!currentLocation) {
      if (locationStatus instanceof HTMLElement) locationStatus.textContent = "Choose “Use My Location” first to share coordinates. Your location is not accessed automatically.";
      return;
    }
    if (locationStatus instanceof HTMLElement) {
      const text = `My shared location: https://www.google.com/maps?q=${currentLocation.latitude},${currentLocation.longitude}`;
      shareOrCopy(text, "Location link shared or copied.", "Location could not be shared. Try copying the coordinates from the report.", locationStatus);
    }
  });
  $("#copy-report")?.addEventListener("click", () => {
    if (!lastReport) {
      if (helpActionStatus instanceof HTMLElement) helpActionStatus.textContent = "Complete an emergency assessment before copying a report.";
      return;
    }
    if (helpActionStatus instanceof HTMLElement) copyText(reportText(), "Report copied.", "Could not copy the report. Try Share Report instead.", helpActionStatus);
  });
  $("#share-report")?.addEventListener("click", () => {
    if (!lastReport) {
      if (helpActionStatus instanceof HTMLElement) helpActionStatus.textContent = "Complete an emergency assessment before sharing a report.";
      return;
    }
    if (helpActionStatus instanceof HTMLElement) shareOrCopy(reportText(), "Report shared.", "Could not share the report. Try Copy Report instead.", helpActionStatus);
  });

  window.addEventListener("popstate", () => {
    const view = new URL(window.location.href).searchParams.get("view") || "home";
    applyView(view);
  });
  const initialView = new URL(window.location.href).searchParams.get("view") || "home";
  applyView(initialView);
  if (initialView === "voice") {
    voiceAnswers = {};
    voiceQuestions = [...baseQuestions];
    voiceIndex = 0;
    renderVoiceQuestion();
  }
})();
