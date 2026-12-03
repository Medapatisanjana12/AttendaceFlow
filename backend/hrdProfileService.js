const supabaseClientManager = require('./supabaseClient');
const {
  getAllUsers,
  findUserById,
  updateUser,
  getAllEmployeeProfileRecords,
  getEmployeeProfileRecord,
  saveEmployeeProfileRecord,
  getInternDetailsRecord,
  saveInternDetailsRecord,
  getPreviousEmploymentRecords,
  savePreviousEmploymentRecords,
  getProfessionalReferencesRecords,
  saveProfessionalReferencesRecords,
  addDocumentAuditLog,
  formatEmployeeDisplayCode,
} = require('./excelservice');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(val) {
  return EMAIL_REGEX.test(String(val || '').trim());
}

function isValidPhone(val) {
  const digits = String(val || '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

function validateSensitiveAndCompensation(personalDetails = {}, internDetails = {}) {
  const pan = String(personalDetails.panNumber || '').trim().toUpperCase();
  const aadhaar = String(personalDetails.aadhaarNumber || '').replace(/\s/g, '');
  if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) throw new Error('PAN number format is invalid.');
  if (aadhaar && !/^\d{12}$/.test(aadhaar)) throw new Error('Aadhaar number must contain exactly 12 digits.');
  for (const [label, value] of [['Salary', personalDetails.salary], ['Stipend', internDetails.stipend]]) {
    if (value !== undefined && value !== null && value !== '' && (!Number.isFinite(Number(value)) || Number(value) < 0)) throw new Error(`${label} must be a non-negative number.`);
  }
  for (const [label, value] of [['Contact number', personalDetails.contactNumber], ["Father's contact number", internDetails.fatherContact], ["Mother's contact number", internDetails.motherContact]]) {
    if (value && !isValidPhone(value)) throw new Error(`${label} format is invalid.`);
  }
}

class HrdProfileService {
  validateCategoryPayload({
    employeeCategory = 'EXPERIENCED',
    personalDetails = {},
    internDetails = {},
    previousCompanies = [],
    professionalReferences = [],
    requireFullCategoryFields = false,
  }) {
    const category = String(employeeCategory || 'EXPERIENCED').toUpperCase() === 'INTERN' ? 'INTERN' : 'EXPERIENCED';
    validateSensitiveAndCompensation(personalDetails, internDetails);

    if (category === 'INTERN') {
      {
        if (internDetails.fatherEmail && !isValidEmail(internDetails.fatherEmail)) {
          throw new Error("Father's optional email address is invalid.");
        }

        if (internDetails.motherEmail && !isValidEmail(internDetails.motherEmail)) {
          throw new Error("Mother's optional email address is invalid.");
        }

        if (internDetails.collegeContact && !isValidPhone(internDetails.collegeContact)) {
          throw new Error('College contact number format is invalid.');
        }
        if (
          internDetails.internshipStartDate &&
          internDetails.internshipEndDate &&
          new Date(internDetails.internshipEndDate) < new Date(internDetails.internshipStartDate)
        ) {
          throw new Error('Internship End Date cannot be earlier than Internship Start Date.');
        }
      }
    } else {
      const cleanCompanies = (Array.isArray(previousCompanies) ? previousCompanies : []).filter(
        (c) => c && (c.companyName || c.designation || c.employmentStartDate)
      );
      for (let i = 0; i < cleanCompanies.length; i++) {
        const c = cleanCompanies[i];
        if (!String(c.companyName || '').trim()) throw new Error(`Previous Company #${i + 1}: Company Name is required.`);
        if (!String(c.designation || '').trim()) throw new Error(`Previous Company #${i + 1}: Previous Designation is required.`);
        if (
          c.employmentStartDate &&
          c.employmentEndDate &&
          new Date(c.employmentEndDate) < new Date(c.employmentStartDate)
        ) {
          throw new Error(`Previous Company #${i + 1}: Employment End Date cannot precede Start Date.`);
        }
      }

      const cleanRefs = (Array.isArray(professionalReferences) ? professionalReferences : []).filter(
        (r) => r && (r.referenceName || r.contactNumber || r.officialEmail || r.companyName)
      );
      if (requireFullCategoryFields && cleanRefs.length > 0 && cleanRefs.length < 2) {
        throw new Error('Please provide complete details for both Reference 1 and Reference 2 when adding professional references.');
      }
      for (let i = 0; i < cleanRefs.length; i++) {
        const r = cleanRefs[i];
        if (!String(r.referenceName || '').trim()) throw new Error(`Reference #${i + 1}: Full Name is required.`);
        if (!String(r.designation || '').trim()) throw new Error(`Reference #${i + 1}: Designation is required.`);
        if (!String(r.companyName || '').trim()) throw new Error(`Reference #${i + 1}: Company Name is required.`);
        if (!isValidPhone(r.contactNumber)) throw new Error(`Reference #${i + 1}: Valid Contact Number is required.`);
        if (!isValidEmail(r.officialEmail)) throw new Error(`Reference #${i + 1}: Valid Official Email Address is required.`);
      }
      if (
        cleanRefs.length >= 2 &&
        String(cleanRefs[0].officialEmail || '').trim().toLowerCase() ===
          String(cleanRefs[1].officialEmail || '').trim().toLowerCase()
      ) {
        throw new Error('Reference 1 and Reference 2 must have distinct colleague official email addresses.');
      }
    }

    return category;
  }

  async syncToSupabase(empId, { profile, internDetails, previousCompanies, professionalReferences }) {
    const client = supabaseClientManager.getClient();
    if (!client) return;

    try {
      await client.from('employee_profiles').upsert({
        employee_id: String(empId),
        employee_category: profile.employeeCategory,
        date_of_birth: profile.dateOfBirth || '',
        gender: profile.gender || '',
        residential_address: profile.residentialAddress || '',
        current_address: profile.currentAddress || profile.residentialAddress || '',
        permanent_address: profile.permanentAddress || profile.residentialAddress || '',
        college_id: profile.collegeId || '',
        college_name: profile.collegeName || '',
        university_name: profile.universityName || '',
        pan_number: profile.panNumber || '',
        aadhaar_number: profile.aadhaarNumber || '',
        salary: profile.salary === '' ? null : profile.salary ?? null,
        employment_type: profile.employmentType || '',
        reporting_manager: profile.reportingManager || '',
        updated_at: profile.updatedAt || new Date().toISOString(),
      });

      if (profile.employeeCategory === 'INTERN' && internDetails) {
        await client.from('intern_details').upsert({
          employee_id: String(empId),
          father_name: internDetails.fatherName || '',
          father_contact: internDetails.fatherContact || '',
          father_email: internDetails.fatherEmail || '',
          mother_name: internDetails.motherName || '',
          mother_contact: internDetails.motherContact || '',
          mother_email: internDetails.motherEmail || '',
          college_name: internDetails.collegeName || '',
          university_name: internDetails.universityName || '',
          course: internDetails.course || '',
          specialization: internDetails.specialization || '',
          academic_year: internDetails.academicYear || '',
          graduation_year: internDetails.graduationYear || '',
          college_address: internDetails.collegeAddress || '',
          college_contact: internDetails.collegeContact || '',
          internship_start_date: internDetails.internshipStartDate || '',
          internship_end_date: internDetails.internshipEndDate || '',
          stipend: internDetails.stipend === '' ? null : internDetails.stipend ?? null,
          assigned_department: internDetails.assignedDepartment || '',
          reporting_manager: internDetails.reportingManager || '',
          internship_role: internDetails.internshipRole || '',
          internship_status: internDetails.internshipStatus || 'Active',
          updated_at: internDetails.updatedAt || new Date().toISOString(),
        });
      } else if (profile.employeeCategory === 'EXPERIENCED') {
        await client.from('previous_employment').delete().eq('employee_id', String(empId));
        if (Array.isArray(previousCompanies) && previousCompanies.length > 0) {
          await client.from('previous_employment').insert(
            previousCompanies.map((c) => ({
              id: c.id,
              employee_id: String(empId),
              company_name: c.companyName,
              company_location: c.companyLocation || '',
              designation: c.designation,
              department: c.department || '',
              employment_start_date: c.employmentStartDate || '',
              employment_end_date: c.employmentEndDate || '',
              reason_for_leaving: c.reasonForLeaving || '',
            }))
          );
        }

        await client.from('professional_references').delete().eq('employee_id', String(empId));
        if (Array.isArray(professionalReferences) && professionalReferences.length > 0) {
          await client.from('professional_references').insert(
            professionalReferences.map((r) => ({
              id: r.id,
              employee_id: String(empId),
              reference_index: r.referenceIndex,
              reference_name: r.referenceName,
              designation: r.designation,
              company_name: r.companyName,
              relationship: r.relationship || '',
              contact_number: r.contactNumber,
              official_email: r.officialEmail,
            }))
          );
        }
      }
    } catch (_) {}
  }

  /**
   * Lists all employees grouped/annotated with HRD category (Intern vs Experienced) for Admin HRD Hub.
   */
  async getHrdCategorizedEmployees({ category = 'All' } = {}) {
    const [users, profiles] = await Promise.all([getAllUsers(), getAllEmployeeProfileRecords()]);
    const empUsers = users.filter((u) => u.role !== 'admin');
    const profMap = new Map(profiles.map((p) => [String(p.employeeId), p]));

    const enriched = await Promise.all(
      empUsers.map(async (u) => {
        const empId = String(u.id);
        const prof = profMap.get(empId) || { employeeCategory: 'EXPERIENCED' };
        const empCategory = prof.employeeCategory || 'EXPERIENCED';

        let internSummary = null;
        let experienceSummary = null;
        if (empCategory === 'INTERN') {
          const intern = await getInternDetailsRecord(empId);
          internSummary = intern
            ? {
                collegeName: intern.collegeName,
                course: intern.course,
                internshipRole: intern.internshipRole,
                internshipStartDate: intern.internshipStartDate,
                internshipEndDate: intern.internshipEndDate,
                internshipStatus: intern.internshipStatus || 'Active',
                reportingManager: intern.reportingManager || prof.reportingManager || '',
                hasParentContacts: Boolean(intern.fatherContact || intern.motherContact),
              }
            : null;
        } else {
          const [prevs, refs] = await Promise.all([
            getPreviousEmploymentRecords(empId),
            getProfessionalReferencesRecords(empId),
          ]);
          experienceSummary = {
            companiesCount: prevs.length,
            latestCompany: prevs[0]?.companyName || '—',
            latestDesignation: prevs[0]?.designation || '—',
            referencesCount: refs.length,
          };
        }

        return {
          userId: empId,
          employeeCode: formatEmployeeDisplayCode(u),
          name: u.name,
          username: u.username,
          email: u.email,
          personalEmail: u.personalEmail || u.email,
          contactNumber: u.contactNumber || '',
          department: u.department || 'IT',
          position: u.position || '',
          joiningDate: u.joiningDate || '',
          accountStatus: u.accountStatus || 'Active',
          employeeCategory: empCategory,
          reportingManager: prof.reportingManager || internSummary?.reportingManager || '',
          internSummary,
          experienceSummary,
        };
      })
    );

    if (category && category !== 'All') {
      const target = String(category).toUpperCase();
      return enriched.filter((e) => e.employeeCategory === target);
    }
    return enriched;
  }

  /**
   * Admin-only full HRD category profile fetch (includes confidential parent/reference contacts).
   */
  async getEmployeeCategoryProfile(employeeId) {
    const user = await findUserById(employeeId);
    if (!user) return null;

    const empId = String(user.id);
    const prof = (await getEmployeeProfileRecord(empId)) || {
      employeeId: empId,
      employeeCategory: 'EXPERIENCED',
      dateOfBirth: '',
      gender: '',
      residentialAddress: '',
      reportingManager: '',
    };

    const [internDetails, previousCompanies, professionalReferences] = await Promise.all([
      getInternDetailsRecord(empId),
      getPreviousEmploymentRecords(empId),
      getProfessionalReferencesRecords(empId),
    ]);

    return {
      employeeId: empId,
      employeeCode: formatEmployeeDisplayCode(user),
      name: user.name,
      email: user.email,
      personalEmail: user.personalEmail || user.email,
      contactNumber: user.contactNumber || '',
      department: user.department || 'IT',
      position: user.position || '',
      joiningDate: prof.employeeCategory === 'INTERN' && internDetails?.internshipStartDate ? internDetails.internshipStartDate : user.joiningDate || '',
      accountStatus: user.accountStatus || 'Active',
      employeeCategory: prof.employeeCategory || 'EXPERIENCED',
      personalDetails: {
        dateOfBirth: prof.dateOfBirth || '',
        dateOfJoining: prof.employeeCategory === 'INTERN' && internDetails?.internshipStartDate ? internDetails.internshipStartDate : user.joiningDate || '',
        gender: prof.gender || '',
        residentialAddress: prof.residentialAddress || '',
        currentAddress: prof.currentAddress || prof.residentialAddress || '',
        permanentAddress: prof.permanentAddress || prof.residentialAddress || '',
        collegeId: prof.collegeId || '',
        panNumber: prof.panNumber || '',
        aadhaarNumber: prof.aadhaarNumber || '',
        salary: prof.salary ?? '',
        employmentType: prof.employmentType || '',
        collegeName: prof.collegeName || internDetails?.collegeName || '',
        universityName: prof.universityName || internDetails?.universityName || '',
        contactNumber: user.contactNumber || '',
        reportingManager: prof.reportingManager || '',
      },
      internDetails: internDetails || null,
      previousCompanies,
      professionalReferences,
    };
  }

  /**
   * Saves/updates HRD Employee Category and confidential category details + writes audit log.
   */
  async saveEmployeeCategoryProfile({
    employeeId,
    employeeCategory,
    employeeDetails = {},
    personalDetails = {},
    internDetails = {},
    previousCompanies = [],
    professionalReferences = [],
    performedBy = 'HR Admin',
    ipAddress = '127.0.0.1',
    requireFullCategoryFields = false,
  }) {
    const user = await findUserById(employeeId);
    if (!user) throw new Error('Employee not found.');

    const empId = String(user.id);
    validateSensitiveAndCompensation({ ...personalDetails, contactNumber: employeeDetails.contactNumber || personalDetails.contactNumber }, internDetails);
    const category = this.validateCategoryPayload({
      employeeCategory,
      personalDetails,
      internDetails,
      previousCompanies,
      professionalReferences,
      requireFullCategoryFields,
    });

    const cleanName = employeeDetails.name ? String(employeeDetails.name).trim() : '';
    const cleanContact = employeeDetails.contactNumber !== undefined ? employeeDetails.contactNumber : personalDetails.contactNumber;
    const cleanPersonalEmail = personalDetails.personalEmail !== undefined ? personalDetails.personalEmail : employeeDetails.personalEmail;

    if (
      cleanName ||
      cleanContact !== undefined ||
      cleanPersonalEmail ||
      employeeDetails.department ||
      employeeDetails.position !== undefined ||
      employeeDetails.joiningDate
    ) {
      await updateUser(empId, {
        ...(cleanName ? { name: cleanName } : {}),
        ...(cleanContact !== undefined ? { contactNumber: String(cleanContact || '').trim() } : {}),
        ...(cleanPersonalEmail ? { personalEmail: String(cleanPersonalEmail).trim().toLowerCase() } : {}),
        ...(employeeDetails.department ? { department: employeeDetails.department } : {}),
        ...(employeeDetails.position !== undefined ? { position: String(employeeDetails.position || '').trim() } : {}),
        ...(employeeDetails.joiningDate ? { joiningDate: employeeDetails.joiningDate } : {}),
      });
    }

    const savedProfile = await saveEmployeeProfileRecord({
      employeeId: empId,
      employeeCategory: category,
      dateOfBirth: personalDetails.dateOfBirth || '',
      gender: personalDetails.gender || '',
      residentialAddress: personalDetails.residentialAddress || '',
      currentAddress: personalDetails.currentAddress || personalDetails.residentialAddress || '',
      permanentAddress: personalDetails.permanentAddress || personalDetails.residentialAddress || '',
      collegeId: personalDetails.collegeId || '',
      collegeName: personalDetails.collegeName || '',
      universityName: personalDetails.universityName || '',
      panNumber: String(personalDetails.panNumber || '').trim().toUpperCase(),
      aadhaarNumber: String(personalDetails.aadhaarNumber || '').replace(/\s/g, ''),
      salary: personalDetails.salary === '' ? '' : personalDetails.salary ?? '',
      employmentType: personalDetails.employmentType || '',
      reportingManager:
        personalDetails.reportingManager ||
        (category === 'INTERN' ? internDetails.reportingManager : '') ||
        '',
      updatedBy: performedBy,
    });

    let savedIntern = null;
    let savedPrev = [];
    let savedRefs = [];

    if (category === 'INTERN') {
      savedIntern = await saveInternDetailsRecord(empId, {
        ...internDetails,
        internshipStartDate: internDetails.internshipStartDate || employeeDetails.joiningDate || user.joiningDate || '',
        assignedDepartment: internDetails.assignedDepartment || user.department || 'IT',
      });
    } else {
      savedPrev = await savePreviousEmploymentRecords(empId, previousCompanies);
      savedRefs = await saveProfessionalReferencesRecords(empId, professionalReferences);
    }

    await this.syncToSupabase(empId, {
      profile: savedProfile,
      internDetails: savedIntern,
      previousCompanies: savedPrev,
      professionalReferences: savedRefs,
    });

    await addDocumentAuditLog({
      employeeId: empId,
      action: 'HRD_CATEGORY_PROFILE_UPDATED',
      performedBy,
      performedRole: 'admin',
      details: `Updated HRD employee category to ${category} (${
        category === 'INTERN'
          ? `College: ${savedIntern?.collegeName || 'N/A'}`
          : `Previous Companies: ${savedPrev.length}, References: ${savedRefs.length}`
      }).`,
      ipAddress,
    });

    return await this.getEmployeeCategoryProfile(empId);
  }
}

const hrdProfileService = new HrdProfileService();
module.exports = hrdProfileService;
