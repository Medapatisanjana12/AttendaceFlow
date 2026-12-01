import React from 'react';

export function createEmptyInternDetails(defaultDept = 'IT') {
  return {
    fatherName: '',
    fatherContact: '',
    fatherEmail: '',
    motherName: '',
    motherContact: '',
    motherEmail: '',
    collegeName: '',
    universityName: '',
    course: '',
    specialization: '',
    academicYear: '',
    graduationYear: '',
    collegeAddress: '',
    collegeContact: '',
    internshipStartDate: '',
    internshipEndDate: '',
    assignedDepartment: defaultDept,
    reportingManager: '',
    internshipRole: '',
    internshipStatus: 'Active',
  };
}

export function createEmptyCompany() {
  return {
    companyName: '',
    companyLocation: '',
    designation: '',
    department: '',
    employmentStartDate: '',
    employmentEndDate: '',
    reasonForLeaving: '',
  };
}

export function createDefaultReferences() {
  return [
    {
      referenceIndex: 1,
      referenceName: '',
      designation: '',
      companyName: '',
      relationship: '',
      contactNumber: '',
      officialEmail: '',
    },
    {
      referenceIndex: 2,
      referenceName: '',
      designation: '',
      companyName: '',
      relationship: '',
      contactNumber: '',
      officialEmail: '',
    },
  ];
}

export default function HrdCategoryFormFields({
  employeeCategory = 'EXPERIENCED',
  onCategoryChange,
  personalDetails = {},
  onPersonalChange,
  internDetails = createEmptyInternDetails(),
  onInternChange,
  previousCompanies = [createEmptyCompany()],
  onPreviousCompaniesChange,
  professionalReferences = createDefaultReferences(),
  onReferencesChange,
  departments = [],
  requireFields = false,
}) {
  const isIntern = employeeCategory === 'INTERN';

  const handlePrevChange = (idx, field, value) => {
    const next = previousCompanies.map((c, i) => (i === idx ? { ...c, [field]: value } : c));
    onPreviousCompaniesChange(next);
  };

  const handleAddPrevCompany = () => {
    onPreviousCompaniesChange([...previousCompanies, createEmptyCompany()]);
  };

  const handleRemovePrevCompany = (idx) => {
    if (previousCompanies.length <= 1) {
      onPreviousCompaniesChange([createEmptyCompany()]);
      return;
    }
    onPreviousCompaniesChange(previousCompanies.filter((_, i) => i !== idx));
  };

  const handleRefChange = (idx, field, value) => {
    const next = professionalReferences.map((r, i) => (i === idx ? { ...r, [field]: value } : r));
    onReferencesChange(next);
  };

  const star = requireFields ? <span className="required-star">*</span> : null;

  return (
    <div className="hrd-category-fields-wrap">
      <div className="form-divider">
        <span>HRD Employee Classification & Background</span>
      </div>

      {/* Category Switcher */}
      <div className="form-group">
        <label>Employee Category <span className="required-star">*</span></label>
        <div className="hrd-category-toggle-group">
          <button
            type="button"
            className={`hrd-cat-toggle-btn ${isIntern ? 'active' : ''}`}
            onClick={() => onCategoryChange('INTERN')}
          >
            Intern Employee
          </button>
          <button
            type="button"
            className={`hrd-cat-toggle-btn ${!isIntern ? 'active' : ''}`}
            onClick={() => onCategoryChange('EXPERIENCED')}
          >
            Experienced Employee
          </button>
        </div>
      </div>

      {/* Additional Personal Information */}
      <div className="hrd-subform-box">
        <h5>Additional Personal Information</h5>
        <div className="form-row">
          <div className="form-group">
            <label>Date of Birth</label>
            <input
              type="date"
              value={personalDetails.dateOfBirth || ''}
              onChange={(e) => onPersonalChange({ ...personalDetails, dateOfBirth: e.target.value })}
            />
          </div>
          <div className="form-group">
            <label>Gender</label>
            <select
              className="formal-select"
              value={personalDetails.gender || ''}
              onChange={(e) => onPersonalChange({ ...personalDetails, gender: e.target.value })}
            >
              <option value="">Select (Optional)</option>
              <option value="Female">Female</option>
              <option value="Male">Male</option>
              <option value="Non-Binary / Other">Non-Binary / Other</option>
              <option value="Prefer Not to Say">Prefer Not to Say</option>
            </select>
          </div>
        </div>
        <div className="form-group">
          <label>Residential Address</label>
          <input
            type="text"
            value={personalDetails.residentialAddress || ''}
            onChange={(e) => onPersonalChange({ ...personalDetails, residentialAddress: e.target.value })}
            placeholder="Street address, City, State, PIN code"
          />
        </div>
      </div>

      {isIntern ? (
        <>
          {/* INTERN: PARENT CONTACT DETAILS */}
          <div className="hrd-subform-box">
            <h5>Parent Contact Details (Restricted to HR / Admin Only)</h5>
            <div className="form-row">
              <div className="form-group">
                <label>Father's Name {star}</label>
                <input
                  type="text"
                  required={requireFields}
                  value={internDetails.fatherName || ''}
                  onChange={(e) => onInternChange({ ...internDetails, fatherName: e.target.value })}
                  placeholder="Father's full name"
                />
              </div>
              <div className="form-group">
                <label>Father's Contact Number {star}</label>
                <input
                  type="tel"
                  required={requireFields}
                  value={internDetails.fatherContact || ''}
                  onChange={(e) => onInternChange({ ...internDetails, fatherContact: e.target.value })}
                  placeholder="+91 98765 43210"
                />
              </div>
            </div>
            <div className="form-group">
              <label>Father's Email Address (Optional)</label>
              <input
                type="email"
                value={internDetails.fatherEmail || ''}
                onChange={(e) => onInternChange({ ...internDetails, fatherEmail: e.target.value })}
                placeholder="father.email@example.com"
              />
            </div>

            <div className="form-row" style={{ marginTop: '10px' }}>
              <div className="form-group">
                <label>Mother's Name {star}</label>
                <input
                  type="text"
                  required={requireFields}
                  value={internDetails.motherName || ''}
                  onChange={(e) => onInternChange({ ...internDetails, motherName: e.target.value })}
                  placeholder="Mother's full name"
                />
              </div>
              <div className="form-group">
                <label>Mother's Contact Number {star}</label>
                <input
                  type="tel"
                  required={requireFields}
                  value={internDetails.motherContact || ''}
                  onChange={(e) => onInternChange({ ...internDetails, motherContact: e.target.value })}
                  placeholder="+91 98765 43211"
                />
              </div>
            </div>
            <div className="form-group">
              <label>Mother's Email Address (Optional)</label>
              <input
                type="email"
                value={internDetails.motherEmail || ''}
                onChange={(e) => onInternChange({ ...internDetails, motherEmail: e.target.value })}
                placeholder="mother.email@example.com"
              />
            </div>
          </div>

          {/* INTERN: COLLEGE INFORMATION */}
          <div className="hrd-subform-box">
            <h5>College & Academic Information</h5>
            <div className="form-row">
              <div className="form-group">
                <label>College Name {star}</label>
                <input
                  type="text"
                  required={requireFields}
                  value={internDetails.collegeName || ''}
                  onChange={(e) => onInternChange({ ...internDetails, collegeName: e.target.value })}
                  placeholder="e.g. Aditya Engineering College"
                />
              </div>
              <div className="form-group">
                <label>University Name</label>
                <input
                  type="text"
                  value={internDetails.universityName || ''}
                  onChange={(e) => onInternChange({ ...internDetails, universityName: e.target.value })}
                  placeholder="e.g. JNTUK"
                />
              </div>
            </div>
            <div className="form-row">
              <div className="form-group">
                <label>Degree / Course {star}</label>
                <input
                  type="text"
                  required={requireFields}
                  value={internDetails.course || ''}
                  onChange={(e) => onInternChange({ ...internDetails, course: e.target.value })}
                  placeholder="e.g. B.Tech"
                />
              </div>
              <div className="form-group">
                <label>Specialization / Department</label>
                <input
                  type="text"
                  value={internDetails.specialization || ''}
                  onChange={(e) => onInternChange({ ...internDetails, specialization: e.target.value })}
                  placeholder="e.g. Computer Science"
                />
              </div>
            </div>
            <div className="form-row">
              <div className="form-group">
                <label>Current Academic Year</label>
                <input
                  type="text"
                  value={internDetails.academicYear || ''}
                  onChange={(e) => onInternChange({ ...internDetails, academicYear: e.target.value })}
                  placeholder="e.g. 4th Year / Final Semester"
                />
              </div>
              <div className="form-group">
                <label>Graduation Year</label>
                <input
                  type="text"
                  value={internDetails.graduationYear || ''}
                  onChange={(e) => onInternChange({ ...internDetails, graduationYear: e.target.value })}
                  placeholder="e.g. 2027"
                />
              </div>
            </div>
            <div className="form-row">
              <div className="form-group">
                <label>College Address</label>
                <input
                  type="text"
                  value={internDetails.collegeAddress || ''}
                  onChange={(e) => onInternChange({ ...internDetails, collegeAddress: e.target.value })}
                  placeholder="Campus address & city"
                />
              </div>
              <div className="form-group">
                <label>College Contact Information</label>
                <input
                  type="text"
                  value={internDetails.collegeContact || ''}
                  onChange={(e) => onInternChange({ ...internDetails, collegeContact: e.target.value })}
                  placeholder="Placement office phone / contact"
                />
              </div>
            </div>
          </div>

          {/* INTERN: INTERNSHIP INFORMATION */}
          <div className="hrd-subform-box">
            <h5>Internship Details</h5>
            <div className="form-row">
              <div className="form-group">
                <label>Internship Start Date {star}</label>
                <input
                  type="date"
                  required={requireFields}
                  value={internDetails.internshipStartDate || ''}
                  onChange={(e) => onInternChange({ ...internDetails, internshipStartDate: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>Internship End Date</label>
                <input
                  type="date"
                  value={internDetails.internshipEndDate || ''}
                  onChange={(e) => onInternChange({ ...internDetails, internshipEndDate: e.target.value })}
                />
              </div>
            </div>
            <div className="form-row">
              <div className="form-group">
                <label>Assigned Department</label>
                <select
                  className="formal-select"
                  value={internDetails.assignedDepartment || 'IT'}
                  onChange={(e) => onInternChange({ ...internDetails, assignedDepartment: e.target.value })}
                >
                  {(departments.length > 0
                    ? departments
                    : [
                        { code: 'IT', name: 'Information Technology' },
                        { code: 'HRD', name: 'Human Resource Development' },
                        { code: 'Finance', name: 'Finance & Accounts' },
                        { code: 'Marketing', name: 'Marketing & Growth' },
                      ]
                  ).map((d) => (
                    <option key={d.id || d.code} value={d.code}>
                      {d.name} ({d.code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label>Reporting Manager</label>
                <input
                  type="text"
                  value={internDetails.reportingManager || ''}
                  onChange={(e) => onInternChange({ ...internDetails, reportingManager: e.target.value })}
                  placeholder="Manager name"
                />
              </div>
            </div>
            <div className="form-row">
              <div className="form-group">
                <label>Internship Role</label>
                <input
                  type="text"
                  value={internDetails.internshipRole || ''}
                  onChange={(e) => onInternChange({ ...internDetails, internshipRole: e.target.value })}
                  placeholder="e.g. Full-Stack Intern"
                />
              </div>
              <div className="form-group">
                <label>Internship Status</label>
                <select
                  className="formal-select"
                  value={internDetails.internshipStatus || 'Active'}
                  onChange={(e) => onInternChange({ ...internDetails, internshipStatus: e.target.value })}
                >
                  <option value="Active">Active</option>
                  <option value="Completed">Completed</option>
                  <option value="Extended">Extended</option>
                  <option value="Converted to Full-Time">Converted to Full-Time</option>
                </select>
              </div>
            </div>
          </div>
        </>
      ) : (
        <>
          {/* EXPERIENCED: PREVIOUS COMPANY HISTORY */}
          <div className="hrd-subform-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
              <h5 style={{ margin: 0 }}>Previous Company Information</h5>
              <button type="button" className="btn-tbl-sm" onClick={handleAddPrevCompany}>
                + Add Another Company
              </button>
            </div>

            {previousCompanies.map((comp, idx) => (
              <div key={idx} className="hrd-repeat-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <strong style={{ fontSize: '12.5px', color: '#242052' }}>Employer Record #{idx + 1}</strong>
                  {previousCompanies.length > 1 && (
                    <button type="button" className="btn-tbl-sm danger" onClick={() => handleRemovePrevCompany(idx)}>
                      Remove
                    </button>
                  )}
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Previous Company Name</label>
                    <input
                      type="text"
                      value={comp.companyName || ''}
                      onChange={(e) => handlePrevChange(idx, 'companyName', e.target.value)}
                      placeholder="e.g. TechNova Systems Pvt Ltd"
                    />
                  </div>
                  <div className="form-group">
                    <label>Company Location</label>
                    <input
                      type="text"
                      value={comp.companyLocation || ''}
                      onChange={(e) => handlePrevChange(idx, 'companyLocation', e.target.value)}
                      placeholder="e.g. Hyderabad, India"
                    />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Previous Designation</label>
                    <input
                      type="text"
                      value={comp.designation || ''}
                      onChange={(e) => handlePrevChange(idx, 'designation', e.target.value)}
                      placeholder="e.g. Software Developer"
                    />
                  </div>
                  <div className="form-group">
                    <label>Department</label>
                    <input
                      type="text"
                      value={comp.department || ''}
                      onChange={(e) => handlePrevChange(idx, 'department', e.target.value)}
                      placeholder="e.g. Engineering"
                    />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Employment Start Date</label>
                    <input
                      type="date"
                      value={comp.employmentStartDate || ''}
                      onChange={(e) => handlePrevChange(idx, 'employmentStartDate', e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label>Employment End Date</label>
                    <input
                      type="date"
                      value={comp.employmentEndDate || ''}
                      onChange={(e) => handlePrevChange(idx, 'employmentEndDate', e.target.value)}
                    />
                  </div>
                </div>
                <div className="form-group">
                  <label>Reason for Leaving (Optional)</label>
                  <input
                    type="text"
                    value={comp.reasonForLeaving || ''}
                    onChange={(e) => handlePrevChange(idx, 'reasonForLeaving', e.target.value)}
                    placeholder="Optional"
                  />
                </div>
              </div>
            ))}
          </div>

          {/* EXPERIENCED: PROFESSIONAL REFERENCES (2 COLLEAGUES) */}
          <div className="hrd-subform-box">
            <h5>Professional References – Two Previous Colleagues</h5>
            <div className="hrd-confidential-notice">
              Confidential HR Data: These contacts are professional references and may only be contacted according to company reference-checking policy and employee consent. Never visible to unauthorized staff.
            </div>

            {professionalReferences.slice(0, 2).map((refItem, idx) => (
              <div key={idx} className="hrd-repeat-card">
                <strong style={{ fontSize: '12.5px', color: '#242052', display: 'block', marginBottom: '8px' }}>
                  Reference {idx + 1} (Previous Colleague)
                </strong>
                <div className="form-row">
                  <div className="form-group">
                    <label>Full Name</label>
                    <input
                      type="text"
                      value={refItem.referenceName || ''}
                      onChange={(e) => handleRefChange(idx, 'referenceName', e.target.value)}
                      placeholder="Colleague full name"
                    />
                  </div>
                  <div className="form-group">
                    <label>Designation</label>
                    <input
                      type="text"
                      value={refItem.designation || ''}
                      onChange={(e) => handleRefChange(idx, 'designation', e.target.value)}
                      placeholder="e.g. Engineering Manager"
                    />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Company Name</label>
                    <input
                      type="text"
                      value={refItem.companyName || ''}
                      onChange={(e) => handleRefChange(idx, 'companyName', e.target.value)}
                      placeholder="Company name"
                    />
                  </div>
                  <div className="form-group">
                    <label>Professional Relationship</label>
                    <input
                      type="text"
                      value={refItem.relationship || ''}
                      onChange={(e) => handleRefChange(idx, 'relationship', e.target.value)}
                      placeholder="e.g. Reporting Manager / Peer Lead"
                    />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Contact Number</label>
                    <input
                      type="tel"
                      value={refItem.contactNumber || ''}
                      onChange={(e) => handleRefChange(idx, 'contactNumber', e.target.value)}
                      placeholder="+91 98765 43210"
                    />
                  </div>
                  <div className="form-group">
                    <label>Official Email Address</label>
                    <input
                      type="email"
                      value={refItem.officialEmail || ''}
                      onChange={(e) => handleRefChange(idx, 'officialEmail', e.target.value)}
                      placeholder="colleague@company.com"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
