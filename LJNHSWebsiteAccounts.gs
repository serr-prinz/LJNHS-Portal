const EDU_GRADE_USERS_URL = "https://script.google.com/macros/s/AKfycbwCB9C6zbxiCnmzY6XUGUF5ujY-n8oS4HJ0f4Hx8GL_UvjLllYCrH3fkQ7tjmCTM3ro/exec";
const EDU_GRADE_MAIN_ADMIN_URL = "https://script.google.com/macros/s/AKfycbwOFk1zMZq5z7GmaUY-wulccRP103k7COEJauj840uGnBDq5u3AKk1BdbbGjPU6j-k/exec";
const PROFILE_COLUMNS = ["Username", "Name", "Recovery Email", "Recovery Contact", "Sex"];
const ACCOUNT_SHEETS = ["Main Administrator", "Administrator", "Teachers", "Students"];
const DASHBOARD_UPDATE_SHEET = "Dashboard Update";
const DASHBOARD_UPDATE_COLUMNS = ["Updated At", "Updated By", "Username", "Changes", "Metrics Snapshot"];
const DASHBOARD_METRIC_KEYS = [
  "enrollee",
  "teachers",
  "transferredIn",
  "transferredOut",
  "balikAral",
  "repeaters",
  "retained",
  "sardos",
  "nonTeaching",
  "staff"
];
const TOKEN_SECRET_PROPERTY = "LJNHS_SESSION_TOKEN_SECRET";
const SESSION_TTL_SECONDS = 8 * 60 * 60;

const REPORTS_FOLDER_ID = "1NRoKqI4E17kX-5lWParDhMHeDv6Phfmr";
const SCHOOL_MATERIALS_FOLDER_ID = "1BniJpLugmhWJ1mF0wk6eGl50i34E31FT";

function doGet(event) {
  const action = event && event.parameter ? String(event.parameter.action || "") : "";
  if (action === "health") {
    return jsonOutput({ status: "success", service: "LJNHS Website Accounts API" });
  }
  return jsonOutput({ status: "error", message: "Use POST for account actions." });
}

function doPost(event) {
  try {
    const request = JSON.parse(event && event.postData && event.postData.contents || "{}");
    let response;
    switch (String(request.action || "")) {
      case "login":
        response = login(request);
        break;
      case "profile":
        response = getProfile(request);
        break;
      case "save_profile":
        response = saveProfile(request);
        break;
      case "directory":
        response = getStudentDirectory(request);
        break;
      case "recovery_contacts":
        response = getRecoveryContacts(request);
        break;
      case "dashboard_updates":
        response = getDashboardUpdates(request);
        break;
      case "save_dashboard_update":
        response = saveDashboardUpdate(request);
        break;
      case "forgot_credentials":
        response = forgotCredentials(request);
        break;
      case "drive_files":
        response = getDriveFiles(request);
        break;
      case "upload_drive_file":
        response = uploadDriveFile(request);
        break;
      case "download_drive_file":
        response = downloadDriveFile(request);
        break;
      case "school_material_files":
        response = getSchoolMaterialFiles(request);
        break;
      default:
        throw new Error("Unknown account action.");
    }
    return jsonOutput(Object.assign({ status: "success" }, response));
  } catch (error) {
    const message = error && error.message ? error.message : "The account request failed.";
    Logger.log("LJNHS account API error: " + message);
    return jsonOutput({ status: "error", message: message });
  }
}

function setupLJNHSAccountDatabase() {
  const spreadsheet = getDatabaseSpreadsheet();
  ACCOUNT_SHEETS.forEach((name) => getAccountSheet(name, spreadsheet));
  getDashboardUpdateSheet(spreadsheet);
}

function login(request) {
  const username = cleanText(request.username, 128);
  const password = String(request.password || "");
  const requestedRole = String(request.role || "").trim().toLowerCase();
  if (!username || !password) throw new Error("Enter your username and password.");

  if (requestedRole === "main_admin") {
    const verified = verifyMainAdministrator(username, password);
    if (!verified) throw new Error("Invalid username or password.");
    const user = {
      username: verified.username || username,
      name: verified.name || username,
      role: "main_admin",
      roleLabel: "Main Administrator",
      category: "Main Administrator",
      isMainAdmin: true
    };
    upsertAccount(user.category, user.username, user.name);
    return { token: createSessionToken(user), user: publicUser(user) };
  }

  const categoryByRole = {
    admin: "Administrator",
    teacher: "Teachers",
    student: "Students"
  };
  const category = categoryByRole[requestedRole];
  if (!category) throw new Error("Select a valid account type.");

  const portalUsers = fetchEduGradeUsers();
  const account = portalUsers.find((item) =>
    normalizeUsername(item.userId || item.username) === normalizeUsername(username) &&
    getAccountCategory(item) === category
  );
  if (!account || !verifyEduGradePassword(username, password, requestedRole, category)) {
    throw new Error("Invalid username or password.");
  }

  syncAccountSheets(portalUsers);
  const user = {
    username: cleanText(account.userId || account.username, 128),
    name: cleanText(account.name || account.userId || username, 200),
    role: requestedRole,
    roleLabel: category === "Teachers" ? "Teacher" : category === "Students" ? "Student" : "Administrator",
    category: category,
    gradeLevel: cleanText(account.gradeLevel, 100),
    sectionName: cleanText(account.sectionName, 100),
    isMainAdmin: false
  };
  return { token: createSessionToken(user), user: publicUser(user) };
}

function verifyMainAdministrator(username, password) {
  const response = callPortal(EDU_GRADE_MAIN_ADMIN_URL, {
    action: "login",
    userId: username,
    password: password,
    role: "admin",
    roleKey: "Main Administrator"
  });
  if (!isPortalSuccess(response)) return null;
  return {
    username: cleanText(response.userId || response.adminId || response.loginId || username, 128),
    name: cleanText(response.name || response.fullName || response.displayName || username, 200)
  };
}

function verifyEduGradePassword(username, password, requestedRole, category) {
  const roleKeys = category === "Teachers"
    ? ["teacher", "adviser"]
    : [requestedRole];
  for (let index = 0; index < roleKeys.length; index += 1) {
    const response = callPortal(EDU_GRADE_USERS_URL, {
      action: "verify_login",
      userId: username,
      password: password,
      role: roleKeys[index]
    });
    if (isPortalSuccess(response)) return true;
  }
  return false;
}

function fetchEduGradeUsers() {
  const response = UrlFetchApp.fetch(EDU_GRADE_USERS_URL + "?action=list_users", {
    method: "get",
    muteHttpExceptions: true,
    followRedirects: true
  });
  if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) {
    throw new Error("Could not reach the EduGrade account database.");
  }
  const payload = parseResponse(response.getContentText(), "EduGrade account database");
  if (!isPortalSuccess(payload) || !Array.isArray(payload.users)) {
    throw new Error("EduGrade returned an invalid account list.");
  }
  return payload.users;
}

function callPortal(url, payload) {
  const response = UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "text/plain;charset=utf-8",
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
    followRedirects: true
  });
  if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) {
    throw new Error("Could not verify the account with EduGrade.");
  }
  return parseResponse(response.getContentText(), "EduGrade authentication service");
}

function parseResponse(text, source) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(source + " returned an invalid response.");
  }
}

function isPortalSuccess(response) {
  return Boolean(response && (response.status === "success" || response.success === true));
}

function getAccountCategory(account) {
  const roles = [account && account.adminRole, account && account.role]
    .map((role) => String(role || "").trim().toLowerCase())
    .filter(Boolean);
  if (account && account.isMainAdmin === true || roles.some((role) =>
    role === "main administrator" || role === "main admin"
  )) {
    return "Main Administrator";
  }
  if (roles.some((role) => role.indexOf("student") !== -1)) return "Students";
  if (roles.some((role) => role.indexOf("teacher") !== -1 || role.indexOf("adviser") !== -1)) return "Teachers";
  if (roles.some((role) => role.indexOf("admin") !== -1)) return "Administrator";
  return "";
}

function getStudentDirectory(request) {
  const user = verifySession(request.token);
  const portalUsers = fetchEduGradeUsers();
  syncAccountSheets(portalUsers);
  const recoveryByUsername = user.isMainAdmin
    ? profileMap("Students")
    : {};
  const students = portalUsers
    .filter((account) => getAccountCategory(account) === "Students")
    .map((account) => {
      const username = cleanText(account.userId || account.username, 128);
      const student = {
        username: username,
        name: cleanText(account.name || username, 200),
        sex: normalizeStudentSex(account.sex),
        gradeLevel: cleanText(account.gradeLevel, 100),
        sectionName: cleanText(account.sectionName, 100),
        status: cleanText(account.status || "Enrolled", 40)
      };
      if (user.isMainAdmin) {
        const profile = recoveryByUsername[normalizeUsername(username)] || {};
        student.recoveryEmail = profile.email || "";
        student.recoveryPhone = profile.phone || "";
      }
      return student;
    })
    .sort((left, right) => left.name.localeCompare(right.name));
  return {
    students: students,
    teachers: getTeacherDirectory(portalUsers),
    dashboard: getDashboardSummary(portalUsers)
  };
}

function getTeacherDirectory(users) {
  const seen = Object.create(null);
  return users
    .filter((account) => getAccountCategory(account) === "Teachers")
    .map((account) => {
      const username = cleanText(account.userId || account.username, 128);
      if (!username) return null;
      const key = normalizeUsername(username);
      if (seen[key]) return null;
      seen[key] = true;
      return {
        username: username,
        name: cleanText(account.name || username, 200),
        category: isAdviserAccount(account) ? "Adviser" : "Teacher",
        role: cleanText(account.role || account.adminRole || "Teacher", 100),
        subject: cleanText(account.subject, 300),
        gradeLevel: cleanText(account.gradeLevel, 100),
        sectionName: cleanText(account.sectionName, 100)
      };
    })
    .filter(Boolean)
    .sort((left, right) => left.name.localeCompare(right.name));
}

function isAdviserAccount(account) {
  const roles = [account && account.adminRole, account && account.role]
    .map((role) => String(role || "").trim().toLowerCase());
  return roles.some((role) => role.indexOf("adviser") !== -1) ||
    Boolean(cleanText(account && account.gradeLevel, 100) &&
      cleanText(account && account.sectionName, 100));
}

function getDashboardSummary(users) {
  const teachersByUsername = Object.create(null);
  const sectionsByKey = Object.create(null);

  function getSection(gradeLevel, sectionName) {
    const grade = cleanText(gradeLevel, 100) || "Unassigned";
    const section = cleanText(sectionName, 100) || "Unassigned";
    const key = JSON.stringify([normalizeUsername(grade), normalizeUsername(section)]);
    if (!sectionsByKey[key]) {
      sectionsByKey[key] = {
        gradeLevel: grade,
        sectionName: section,
        adviserIds: Object.create(null),
        adviserNames: [],
        studentIds: Object.create(null),
        studentCount: 0,
        maleStudentCount: 0,
        femaleStudentCount: 0
      };
    }
    return sectionsByKey[key];
  }

  users.forEach((account) => {
    const category = getAccountCategory(account);
    const username = cleanText(account.userId || account.username, 128);
    if (!username) return;

    if (category === "Teachers") {
      const usernameKey = normalizeUsername(username);
      teachersByUsername[usernameKey] = true;
      const gradeLevel = cleanText(account.gradeLevel, 100);
      const sectionName = cleanText(account.sectionName, 100);
      if (!isAdviserAccount(account)) return;

      const section = getSection(gradeLevel, sectionName);
      if (!section.adviserIds[usernameKey]) {
        section.adviserIds[usernameKey] = true;
        section.adviserNames.push(cleanText(account.name || username, 200));
      }
    } else if (category === "Students") {
      const section = getSection(account.gradeLevel, account.sectionName);
      const usernameKey = normalizeUsername(username);
      if (!section.studentIds[usernameKey]) {
        section.studentIds[usernameKey] = true;
        section.studentCount += 1;
        const sex = normalizeStudentSex(account.sex);
        if (sex === "Male") section.maleStudentCount += 1;
        else if (sex === "Female") section.femaleStudentCount += 1;
      }
    }
  });

  const sections = Object.keys(sectionsByKey).map((key) => {
    const section = sectionsByKey[key];
    section.adviserNames.sort((left, right) => left.localeCompare(right));
    return {
      gradeLevel: section.gradeLevel,
      sectionName: section.sectionName,
      adviserNames: section.adviserNames,
      adviserCount: section.adviserNames.length,
      studentCount: section.studentCount,
      maleStudentCount: section.maleStudentCount,
      femaleStudentCount: section.femaleStudentCount
    };
  }).sort((left, right) =>
    left.gradeLevel.localeCompare(right.gradeLevel, undefined, { numeric: true, sensitivity: "base" }) ||
    left.sectionName.localeCompare(right.sectionName, undefined, { sensitivity: "base" })
  );

  return {
    teacherCount: Object.keys(teachersByUsername).length,
    sections: sections
  };
}

function getProfile(request) {
  const user = verifySession(request.token);
  const profile = findAccount(user.category, user.username);
  return {
    profile: {
      username: user.username,
      name: user.name,
      role: user.roleLabel,
      email: profile ? profile.email : "",
      phone: profile ? profile.phone : ""
    }
  };
}

function saveProfile(request) {
  const user = verifySession(request.token);
  const email = cleanText(request.email, 254);
  const phone = cleanText(request.phone, 32);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Enter a valid recovery email address.");
  }
  if (!/^[0-9+().\-\s]{7,32}$/.test(phone)) {
    throw new Error("Enter a valid recovery contact number.");
  }
  upsertAccount(user.category, user.username, user.name, email, phone);
  return {
    profile: {
      username: user.username,
      name: user.name,
      role: user.roleLabel,
      email: email,
      phone: phone
    }
  };
}

function getRecoveryContacts(request) {
  const user = verifySession(request.token);
  if (!user.isMainAdmin) throw new Error("Only the Main Administrator can view recovery contacts.");
  const profiles = [];
  ACCOUNT_SHEETS.forEach((category) => {
    readAccountRecords(category).forEach((record) => {
      profiles.push({
        category: category,
        username: record.username,
        name: record.name,
        email: record.email,
        phone: record.phone
      });
    });
  });
  return { profiles: profiles };
}

function getDashboardUpdates(request) {
  verifySession(request.token);
  const sheet = getDashboardUpdateSheet();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { updates: [], metrics: null };
  const updates = sheet.getRange(2, 1, lastRow - 1, DASHBOARD_UPDATE_COLUMNS.length)
    .getDisplayValues()
    .map((row) => {
      let changes;
      try {
        changes = JSON.parse(row[3]);
      } catch (error) {
        throw new Error("A dashboard update record in the database is invalid.");
      }
      if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
        throw new Error("A dashboard update record in the database is invalid.");
      }
      return {
        updatedAt: row[0],
        updatedBy: row[1],
        changes: changes
      };
    })
    .reverse();
  let metrics;
  try {
    metrics = JSON.parse(sheet.getRange(lastRow, 5).getDisplayValue());
  } catch (error) {
    throw new Error("The latest dashboard metrics in the database are invalid.");
  }
  if (!metrics || typeof metrics !== "object" || Array.isArray(metrics)) {
    throw new Error("The latest dashboard metrics in the database are invalid.");
  }
  if (DASHBOARD_METRIC_KEYS.some((metric) => !Number.isFinite(metrics[metric]))) {
    throw new Error("The latest dashboard metrics in the database are invalid.");
  }
  return { updates: updates, metrics: metrics };
}

function saveDashboardUpdate(request) {
  const user = verifySession(request.token);
  if (user.role !== "admin" && !user.isMainAdmin) {
    throw new Error("Only administrators can update dashboard figures.");
  }
  const requestedMetrics = request.metrics;
  if (!requestedMetrics || typeof requestedMetrics !== "object" || Array.isArray(requestedMetrics) ||
    Object.keys(requestedMetrics).length !== DASHBOARD_METRIC_KEYS.length ||
    DASHBOARD_METRIC_KEYS.some((metric) => !Number.isFinite(requestedMetrics[metric]))) {
    throw new Error("The dashboard metrics are invalid.");
  }
  const metrics = {};
  DASHBOARD_METRIC_KEYS.forEach((metric) => metrics[metric] = requestedMetrics[metric]);
  const requestedChanges = request.changes;
  if (!requestedChanges || typeof requestedChanges !== "object" || Array.isArray(requestedChanges)) {
    throw new Error("Dashboard changes are required.");
  }
  const changes = {};
  Object.keys(requestedChanges).forEach((metric) => {
    const change = requestedChanges[metric];
    if (DASHBOARD_METRIC_KEYS.indexOf(metric) === -1 ||
      !change || !Number.isFinite(change.from) || !Number.isFinite(change.to) ||
      change.from === change.to || metrics[metric] !== change.to) {
      throw new Error("The dashboard update contains invalid changes.");
    }
    changes[metric] = { from: change.from, to: change.to };
  });
  if (Object.keys(changes).length === 0) {
    throw new Error("At least one dashboard figure must change.");
  }

  const update = {
    updatedAt: new Date().toISOString(),
    updatedBy: cleanText(user.name || user.username, 200),
    changes: changes,
    metrics: metrics
  };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getDashboardUpdateSheet();
    sheet.appendRow([
      update.updatedAt,
      update.updatedBy,
      cleanText(user.username, 128),
      JSON.stringify(update.changes),
      JSON.stringify(update.metrics)
    ]);
  } finally {
    lock.releaseLock();
  }
  return { update: update };
}

function forgotCredentials(request) {
  const identifier = cleanText(request.identifier, 254).toLowerCase();
  const contactPref = String(request.contactPref || "email").trim().toLowerCase();
  if (!identifier) throw new Error("Enter your username, recovery email, or contact number.");
  if (contactPref !== "email" && contactPref !== "sms") {
    throw new Error("Choose email or SMS for receiving your credentials.");
  }

  enforceForgotRateLimit(identifier);

  const portalUsers = fetchEduGradeUsers();
  const matched = portalUsers.find((account) =>
    normalizeUsername(account.userId || account.username) === identifier
  );
  let category = matched ? getAccountCategory(matched) : "";
  let username = matched ? cleanText(matched.userId || matched.username, 128) : "";
  let name = matched ? cleanText(matched.name || username, 200) : "";

  if (!matched) {
    ACCOUNT_SHEETS.forEach((sheetCategory) => {
      if (matched) return;
      readAccountRecords(sheetCategory).forEach((record) => {
        const email = String(record.email || "").trim().toLowerCase();
        const phone = String(record.phone || "").replace(/[^0-9+]/g, "");
        const identifierDigits = identifier.replace(/[^0-9+]/g, "");
        if (email === identifier || (identifierDigits && phone === identifierDigits)) {
          category = sheetCategory;
          username = record.username;
          name = record.name;
        }
      });
    });
    if (!username) {
      throw new Error("No account matches that username, email, or contact number.");
    }
  }

  const account = findAccount(category, username);
  const email = account ? account.email : "";
  const phone = account ? account.phone : "";
  const portalPassword = matched ? cleanText(matched.password, 128) : "";

  if (contactPref === "email") {
    if (!email) throw new Error("This account has no recovery email on file. Please set one in your profile or contact the Main Administrator.");
    MailApp.sendEmail({
      to: email,
      subject: "LJNHS EduSystem — Your Account Credentials",
      body:
        "Hello " + (name || username) + ",\n\n" +
        "Here are your EduSystem sign-in credentials:\n\n" +
        "Username: " + username + "\n" +
        "Password: " + portalPassword + "\n\n" +
        "Keep this message safe and delete it after use.\n\n" +
        "Lopez Jaena National High School"
    });
    return {
      sent: "email",
      maskedContact: maskEmail(email),
      message: "Your credentials were sent to " + maskEmail(email) + "."
    };
  }

  if (!phone) throw new Error("This account has no recovery contact number on file. Please set one in your profile or contact the Main Administrator.");
  const messageBody = "LJNHS EduSystem — Username: " + username + " | Password: " + portalPassword;
  return {
    sent: "sms",
    phone: phone,
    smsBody: messageBody,
    message: "Opening an SMS draft to " + maskPhone(phone) + "."
  };
}

function enforceForgotRateLimit(identifier) {
  const properties = PropertiesService.getScriptProperties();
  const propertyKey = "FORGOT_RATE_" + Utilities.base64EncodeWebSafe(identifier).slice(0, 40);
  const last = Number(properties.getProperty(propertyKey) || 0);
  if (Date.now() - last < 60000) {
    throw new Error("Please wait a minute before requesting your credentials again.");
  }
  properties.setProperty(propertyKey, String(Date.now()));
}

function maskEmail(email) {
  const parts = String(email || "").split("@");
  if (parts.length !== 2 || !parts[0]) return "your recovery email";
  const local = parts[0];
  const visible = local.slice(0, Math.min(2, local.length));
  return visible + "***@" + parts[1];
}

function maskPhone(phone) {
  const digits = String(phone || "").replace(/[^0-9]/g, "");
  if (digits.length < 4) return "your recovery number";
  return "***" + digits.slice(-4);
}

function syncAccountSheets(users) {
  const categories = ACCOUNT_SHEETS;
  const grouped = {};
  categories.forEach((category) => grouped[category] = []);
  users.forEach((account) => {
    const category = getAccountCategory(account);
    if (!grouped[category]) return;
    const username = cleanText(account.userId || account.username, 128);
    if (!username) return;
    grouped[category].push({
      username: username,
      name: cleanText(account.name || username, 200),
      sex: category === "Students" ? normalizeStudentSex(account.sex) : ""
    });
  });

  categories.forEach((category) => {
    if (category === "Main Administrator" && grouped[category].length === 0) return;
    const existing = profileMap(category);
    const records = grouped[category].map((account) => {
      const prior = existing[normalizeUsername(account.username)] || {};
      return {
        username: account.username,
        name: account.name,
        email: prior.email || "",
        phone: prior.phone || "",
        sex: account.sex
      };
    });
    writeAccountRecords(category, records);
  });
  getAccountSheet("Main Administrator");
}

function profileMap(category) {
  const map = {};
  readAccountRecords(category).forEach((record) => {
    map[normalizeUsername(record.username)] = record;
  });
  return map;
}

function findAccount(category, username) {
  return profileMap(category)[normalizeUsername(username)] || null;
}

function upsertAccount(category, username, name, email, phone) {
  if (ACCOUNT_SHEETS.indexOf(category) === -1) throw new Error("Invalid account category.");
  const records = readAccountRecords(category);
  const key = normalizeUsername(username);
  const index = records.findIndex((record) => normalizeUsername(record.username) === key);
  const existing = index === -1 ? {} : records[index];
  const record = {
    username: cleanText(username, 128),
    name: cleanText(name || existing.name || username, 200),
    email: email === undefined ? existing.email || "" : email,
    phone: phone === undefined ? existing.phone || "" : phone,
    sex: existing.sex || ""
  };
  if (index === -1) records.push(record);
  else records[index] = record;
  writeAccountRecords(category, records);
}

function readAccountRecords(category) {
  const sheet = getAccountSheet(category);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  return sheet.getRange(2, 1, lastRow - 1, PROFILE_COLUMNS.length).getDisplayValues()
    .filter((row) => String(row[0] || "").trim())
    .map((row) => ({
      username: String(row[0] || "").trim(),
      name: String(row[1] || "").trim(),
      email: String(row[2] || "").trim(),
      phone: String(row[3] || "").trim(),
      sex: String(row[4] || "").trim()
    }));
}

function writeAccountRecords(category, records) {
  const sheet = getAccountSheet(category);
  sheet.clearContents();
  sheet.getRange(1, 1, 1, PROFILE_COLUMNS.length).setValues([PROFILE_COLUMNS]);
  if (records.length) {
    const values = records.map((record) => [
      record.username,
      record.name,
      record.email || "",
      record.phone || "",
      record.sex || ""
    ]);
    sheet.getRange(2, 1, values.length, PROFILE_COLUMNS.length).setValues(values);
  }
  sheet.setFrozenRows(1);
}

function getAccountSheet(category, spreadsheet) {
  if (ACCOUNT_SHEETS.indexOf(category) === -1) throw new Error("Invalid account category.");
  const book = spreadsheet || getDatabaseSpreadsheet();
  let sheet = book.getSheetByName(category);
  if (!sheet) sheet = book.insertSheet(category);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, PROFILE_COLUMNS.length).setValues([PROFILE_COLUMNS]);
    sheet.setFrozenRows(1);
  } else {
    const header = sheet.getRange(1, 1, 1, PROFILE_COLUMNS.length).getDisplayValues()[0];
    if (PROFILE_COLUMNS.some((column, index) => header[index] !== column)) {
      sheet.getRange(1, 1, 1, PROFILE_COLUMNS.length).setValues([PROFILE_COLUMNS]);
    }
  }
  return sheet;
}

function getDashboardUpdateSheet(spreadsheet) {
  const book = spreadsheet || getDatabaseSpreadsheet();
  let sheet = book.getSheetByName(DASHBOARD_UPDATE_SHEET);
  if (!sheet) sheet = book.insertSheet(DASHBOARD_UPDATE_SHEET);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, DASHBOARD_UPDATE_COLUMNS.length).setValues([DASHBOARD_UPDATE_COLUMNS]);
    sheet.setFrozenRows(1);
  } else {
    const header = sheet.getRange(1, 1, 1, DASHBOARD_UPDATE_COLUMNS.length).getDisplayValues()[0];
    if (DASHBOARD_UPDATE_COLUMNS.some((column, index) => header[index] !== column)) {
      throw new Error("The Dashboard Update sheet has unexpected columns.");
    }
  }
  return sheet;
}

function getDatabaseSpreadsheet() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error("Bind this script to the LJNHS accounts spreadsheet.");
  return spreadsheet;
}

function createSessionToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    username: user.username,
    name: user.name,
    role: user.role,
    roleLabel: user.roleLabel,
    category: user.category,
    gradeLevel: user.gradeLevel || "",
    sectionName: user.sectionName || "",
    isMainAdmin: user.isMainAdmin === true,
    expiresAt: now + SESSION_TTL_SECONDS
  };
  const encoded = Utilities.base64EncodeWebSafe(JSON.stringify(claims));
  const signature = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(encoded, getTokenSecret())
  );
  return encoded + "." + signature;
}

function verifySession(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 2) throw new Error("Your session has expired. Please sign in again.");
  const expected = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(parts[0], getTokenSecret())
  );
  if (expected !== parts[1]) throw new Error("Your session is invalid. Please sign in again.");
  let claims;
  try {
    claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  } catch (error) {
    throw new Error("Your session is invalid. Please sign in again.");
  }
  if (!claims || claims.expiresAt < Math.floor(Date.now() / 1000)) {
    throw new Error("Your session has expired. Please sign in again.");
  }
  return claims;
}

function getTokenSecret() {
  const properties = PropertiesService.getScriptProperties();
  let secret = properties.getProperty(TOKEN_SECRET_PROPERTY);
  if (!secret) {
    secret = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid();
    properties.setProperty(TOKEN_SECRET_PROPERTY, secret);
  }
  return secret;
}

function publicUser(user) {
  return {
    username: user.username,
    name: user.name,
    role: user.role,
    roleLabel: user.roleLabel,
    category: user.category,
    gradeLevel: user.gradeLevel || "",
    sectionName: user.sectionName || "",
    isMainAdmin: user.isMainAdmin === true
  };
}

function normalizeUsername(value) {
  return String(value || "").trim().toLowerCase();
}

function cleanText(value, maxLength) {
  return String(value == null ? "" : value).trim().slice(0, maxLength);
}

function normalizeStudentSex(value) {
  const sex = cleanText(value, 20).toLowerCase();
  if (sex === "male" || sex === "m") return "Male";
  if (sex === "female" || sex === "f") return "Female";
  return "";
}

function jsonOutput(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

function getDriveFiles(request) {
  verifySession(request.token);
  const folder = getReportsFolder();
  const files = [];

  const filesIter = folder.getFiles();
  while (filesIter.hasNext()) {
    const file = filesIter.next();
    files.push({
      id: file.getId(),
      name: file.getName(),
      size: file.getSize(),
      lastModifiedDateTime: file.getLastUpdated().toISOString(),
      webUrl: file.getUrl(),
      folderLabel: "SCHOOL FORMS"
    });
  }

  const subFolders = folder.getFolders();
  while (subFolders.hasNext()) {
    const sub = subFolders.next();
    const label = sub.getName();
    const subFiles = sub.getFiles();
    while (subFiles.hasNext()) {
      const file = subFiles.next();
      files.push({
        id: file.getId(),
        name: file.getName(),
        size: file.getSize(),
        lastModifiedDateTime: file.getLastUpdated().toISOString(),
        webUrl: file.getUrl(),
        folderLabel: label
      });
    }
  }
  return { files: files };
}

function uploadDriveFile(request) {
  const claims = verifySession(request.token);
  if (!claims.isMainAdmin) throw new Error("Only Main Administrator can upload school forms.");

  const fileName = cleanText(request.fileName, 255);
  const mimeType = cleanText(request.mimeType || "application/octet-stream", 128);
  const base64Data = request.base64Data;
  if (!fileName || !base64Data) throw new Error("File name and content are required.");

  const folder = getReportsFolder();
  const decoded = Utilities.base64Decode(base64Data);
  const blob = Utilities.newBlob(decoded, mimeType, fileName);
  const file = folder.createFile(blob);

  return {
    success: true,
    file: {
      id: file.getId(),
      name: file.getName(),
      webUrl: file.getUrl()
    }
  };
}

function downloadDriveFile(request) {
  verifySession(request.token);
  const fileId = cleanText(request.fileId, 128);
  if (!fileId) throw new Error("File id is required.");

  const file = DriveApp.getFileById(fileId);
  const size = file.getSize();
  if (size > 25 * 1024 * 1024) throw new Error("Files larger than 25 MB must be downloaded from Google Drive directly.");

  const blob = file.getBlob();
  return {
    file: {
      id: file.getId(),
      name: file.getName(),
      mimeType: blob.getContentType() || "application/octet-stream",
      base64Data: Utilities.base64Encode(blob.getBytes())
    }
  };
}

function getReportsFolder() {
  try {
    return DriveApp.getFolderById(REPORTS_FOLDER_ID);
  } catch (error) {
    throw new Error(
      "The Reports & Forms Google Drive folder is not accessible. " +
      "Share folder 1NRoKqI4E17kX-5lWParDhMHeDv6Phfmr with the Apps Script owner " +
      "and reauthorize the deployed web app."
    );
  }
}

function getSchoolMaterialFiles(request) {
  verifySession(request.token);
  let folder;
  try {
    folder = DriveApp.getFolderById(SCHOOL_MATERIALS_FOLDER_ID);
  } catch (error) {
    throw new Error("The School Materials Google Drive folder is not accessible.");
  }

  const files = [];
  const folders = folder.getFolders();
  while (folders.hasNext()) {
    const item = folders.next();
    files.push({
      id: item.getId(),
      name: item.getName(),
      type: "Folder",
      lastModifiedDateTime: item.getLastUpdated().toISOString(),
      webUrl: item.getUrl()
    });
  }
  const directFiles = folder.getFiles();
  while (directFiles.hasNext()) {
    const item = directFiles.next();
    files.push({
      id: item.getId(),
      name: item.getName(),
      type: "File",
      lastModifiedDateTime: item.getLastUpdated().toISOString(),
      webUrl: item.getUrl()
    });
  }
  return { files: files };
}
