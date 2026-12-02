import React from 'react';

export function createEmptyInternDetails(defaultDept = 'IT') {
  return {
    fatherName: '', fatherContact: '', fatherEmail: '', motherName: '', motherContact: '', motherEmail: '',
    collegeName: '', universityName: '', collegeId: '', panNumber: '', aadhaarNumber: '',
    course: '', specialization: '', academicYear: '', graduationYear: '', collegeAddress: '', collegeContact: '',
    internshipStartDate: '', internshipEndDate: '', stipend: '', assignedDepartment: defaultDept,
    reportingManager: '', internshipRole: '', internshipStatus: 'Active',
  };
}

export function createEmptyCompany() {
  return { companyName: '', companyLocation: '', designation: '', department: '', employmentStartDate: '', employmentEndDate: '', reasonForLeaving: '' };
}

export function createDefaultReferences() {
  return [1, 2].map((referenceIndex) => ({ referenceIndex, referenceName: '', designation: '', companyName: '', relationship: '', contactNumber: '', officialEmail: '' }));
}

const field = (label, value, onChange, type = 'text', attrs = {}) => (
  <div className="form-group" key={label}>
    <label>{label}</label>
    <input type={type} value={value ?? ''} onChange={(e) => onChange(e.target.value)} {...attrs} />
  </div>
);

export default function HrdCategoryFormFields({
  employeeCategory = 'EXPERIENCED', onCategoryChange, personalDetails = {}, onPersonalChange,
  internDetails = createEmptyInternDetails(), onInternChange, employeeDetails = {}, onEmployeeChange,
  previousCompanies = [], onPreviousCompaniesChange, professionalReferences = [], onReferencesChange,
  departments = [], requireFields = false,
}) {
  const isIntern = employeeCategory === 'INTERN';
  const setPersonal = (key, value) => onPersonalChange({ ...personalDetails, [key]: value });
  const setIntern = (key, value) => onInternChange({ ...internDetails, [key]: value });
  const setEmployee = (key, value) => onEmployeeChange?.({ ...employeeDetails, [key]: value });
  const collegeUniversityName = [
    personalDetails.collegeName || internDetails.collegeName,
    personalDetails.universityName || internDetails.universityName,
  ].filter((value, index, all) => value && (index === 0 || value !== all[0])).join(' / ');
  const setCollegeUniversityName = (value) => {
    const [collegeName, universityName = ''] = value.split(' / ');
    onPersonalChange({ ...personalDetails, collegeName, universityName });
    onInternChange({ ...internDetails, collegeName, universityName });
  };
  const deptOptions = departments.length ? departments : [
    { code: 'IT', name: 'Information Technology' }, { code: 'HRD', name: 'Human Resource Development' },
    { code: 'Finance', name: 'Finance & Accounts' }, { code: 'Marketing', name: 'Marketing & Growth' },
  ];
  const rows = [
    <div className="form-group" key="Department"><label>Department</label><select required={requireFields} className="formal-select" value={employeeDetails.department || 'IT'} onChange={(e) => setEmployee('department', e.target.value)}>{deptOptions.map((d) => <option key={d.id || d.code} value={d.code}>{d.name} ({d.code})</option>)}</select></div>,
    field('Employee Name', employeeDetails.name, (v) => setEmployee('name', v), 'text', { required: requireFields }),
    field('Contact Number', employeeDetails.contactNumber, (v) => setEmployee('contactNumber', v), 'tel', { required: requireFields, inputMode: 'tel', autoComplete: 'tel' }),
    field('Designation', employeeDetails.position, (v) => setEmployee('position', v), 'text', { required: requireFields }),
    field('College ID', personalDetails.collegeId || internDetails.collegeId, (v) => { setPersonal('collegeId', v); setIntern('collegeId', v); }),
    field('College / University Name', collegeUniversityName, setCollegeUniversityName),
    field('PAN Number', personalDetails.panNumber || internDetails.panNumber, (v) => { setPersonal('panNumber', v.toUpperCase()); setIntern('panNumber', v.toUpperCase()); }, 'text', { pattern: '[A-Za-z]{5}[0-9]{4}[A-Za-z]', maxLength: 10, autoComplete: 'off' }),
    field('Aadhaar Number', personalDetails.aadhaarNumber || internDetails.aadhaarNumber, (v) => { const digits = v.replace(/\D/g, '').slice(0, 12); setPersonal('aadhaarNumber', digits); setIntern('aadhaarNumber', digits); }, 'text', { inputMode: 'numeric', pattern: '[0-9]{12}', maxLength: 12, autoComplete: 'off' }),
    field('Mother Contact Number', internDetails.motherContact, (v) => setIntern('motherContact', v), 'tel', { inputMode: 'tel' }),
    field('Father Contact Number', internDetails.fatherContact, (v) => setIntern('fatherContact', v), 'tel', { inputMode: 'tel' }),
    <div className="form-group" key="Current Address"><label>Current Address</label><textarea rows="2" value={personalDetails.currentAddress || personalDetails.residentialAddress || ''} onChange={(e) => setPersonal('currentAddress', e.target.value)} /></div>,
    <div className="form-group" key="Permanent Address"><label>Permanent Address</label><textarea rows="2" value={personalDetails.permanentAddress || personalDetails.residentialAddress || ''} onChange={(e) => setPersonal('permanentAddress', e.target.value)} /></div>,
  ];

  return <div className="hrd-category-fields-wrap">
    <div className="form-divider"><span>HRD Employee Classification & Background</span></div>
    <div className="form-group"><label>Employee Category</label><div className="hrd-category-toggle-group">
      <button type="button" className={`hrd-cat-toggle-btn ${isIntern ? 'active' : ''}`} onClick={() => onCategoryChange('INTERN')}>Intern Employee</button>
      <button type="button" className={`hrd-cat-toggle-btn ${!isIntern ? 'active' : ''}`} onClick={() => onCategoryChange('EXPERIENCED')}>Experienced Employee</button>
    </div></div>
    <div className="hrd-subform-box"><h5>{isIntern ? 'Intern Employee Details' : 'Experienced Employee Details'}</h5>
      <div className="form-row">{rows.slice(0, 4)}</div>
      <div className="form-row">{rows.slice(4, 8)}</div>
      <div className="form-row">{rows.slice(8, 10)}</div>
      {rows.slice(10)}
      {isIntern ? <>
        {field('Stipend', internDetails.stipend, (v) => setIntern('stipend', v), 'number', { min: '0', step: '0.01', inputMode: 'decimal' })}
        <div className="form-row">{field('Date of Birth', personalDetails.dateOfBirth, (v) => setPersonal('dateOfBirth', v), 'date')}{field('Date of Joining', internDetails.internshipStartDate || employeeDetails.joiningDate, (v) => { setIntern('internshipStartDate', v); setEmployee('joiningDate', v); }, 'date', { required: requireFields })}</div>
        {field('Relieving Date', internDetails.internshipEndDate, (v) => setIntern('internshipEndDate', v), 'date', { min: internDetails.internshipStartDate || undefined })}
        <div className="form-group"><label>Gender</label><select className="formal-select" value={personalDetails.gender || ''} onChange={(e) => setPersonal('gender', e.target.value)}><option value="">Select (Optional)</option><option>Female</option><option>Male</option><option>Non-Binary / Other</option><option>Prefer Not to Say</option></select></div>
      </> : <>
        {field('Salary', personalDetails.salary, (v) => setPersonal('salary', v), 'number', { min: '0', step: '0.01', inputMode: 'decimal' })}
        <div className="form-group"><label>Employment Type</label><select className="formal-select" value={personalDetails.employmentType || ''} onChange={(e) => setPersonal('employmentType', e.target.value)}><option value="">Select (Optional)</option><option>Full-time</option><option>Part-time</option><option>Contract</option><option>Internship</option><option>Temporary</option></select></div>
        {field('Date of Birth', personalDetails.dateOfBirth, (v) => setPersonal('dateOfBirth', v), 'date')}
        <div className="form-group"><label>Gender</label><select className="formal-select" value={personalDetails.gender || ''} onChange={(e) => setPersonal('gender', e.target.value)}><option value="">Select (Optional)</option><option>Female</option><option>Male</option><option>Non-Binary / Other</option><option>Prefer Not to Say</option></select></div>
        {field('Date of Joining', employeeDetails.joiningDate, (v) => setEmployee('joiningDate', v), 'date', { required: requireFields })}
      </>}
    </div>
    {isIntern && <div className="hrd-subform-box"><h5>Additional Internship Information</h5>
      <div className="form-row">{field("Father's Name", internDetails.fatherName, (v) => setIntern('fatherName', v))}{field("Mother's Name", internDetails.motherName, (v) => setIntern('motherName', v))}</div>
      <div className="form-row">{field("Father's Email", internDetails.fatherEmail, (v) => setIntern('fatherEmail', v), 'email')}{field("Mother's Email", internDetails.motherEmail, (v) => setIntern('motherEmail', v), 'email')}</div>
      <div className="form-row">{field('Degree / Course', internDetails.course, (v) => setIntern('course', v))}{field('Specialization', internDetails.specialization, (v) => setIntern('specialization', v))}</div>
      <div className="form-row">{field('Academic Year', internDetails.academicYear, (v) => setIntern('academicYear', v))}{field('Graduation Year', internDetails.graduationYear, (v) => setIntern('graduationYear', v))}</div>
      <div className="form-row">{field('College Address', internDetails.collegeAddress, (v) => setIntern('collegeAddress', v))}{field('College Contact', internDetails.collegeContact, (v) => setIntern('collegeContact', v), 'tel')}</div>
      <div className="form-row">{field('Reporting Manager', internDetails.reportingManager, (v) => setIntern('reportingManager', v))}{field('Internship Role', internDetails.internshipRole, (v) => setIntern('internshipRole', v))}</div>
      <div className="form-group"><label>Internship Status</label><select className="formal-select" value={internDetails.internshipStatus || 'Active'} onChange={(e) => setIntern('internshipStatus', e.target.value)}><option>Active</option><option>Completed</option><option>Extended</option><option>Converted to Full-Time</option></select></div>
    </div>}
    {!isIntern && <div className="hrd-subform-box"><h5>Previous Company Information</h5>{(previousCompanies || []).map((c, i) => <div className="hrd-repeat-card" key={c.id || i}><div className="form-row">{['companyName','companyLocation','designation','department','employmentStartDate','employmentEndDate','reasonForLeaving'].map((key) => field(key.replace(/([A-Z])/g, ' $1'), c[key], (v) => onPreviousCompaniesChange(previousCompanies.map((x, j) => j === i ? { ...x, [key]: v } : x)), key.toLowerCase().includes('date') ? 'date' : 'text'))}</div>{previousCompanies.length > 1 && <button type="button" className="btn-tbl-sm danger" onClick={() => onPreviousCompaniesChange(previousCompanies.filter((_, j) => j !== i))}>Remove</button>}</div>)}
      <button type="button" className="btn-tbl-sm" onClick={() => onPreviousCompaniesChange([...(previousCompanies || []), createEmptyCompany()])}>+ Add Another Company</button>
      <h5 style={{ marginTop: 16 }}>Professional References</h5>{(professionalReferences || []).map((r, i) => <div className="form-row" key={i}>{['referenceName','designation','companyName','contactNumber','officialEmail'].map((key) => field(key.replace(/([A-Z])/g, ' $1'), r[key], (v) => onReferencesChange(professionalReferences.map((x, j) => j === i ? { ...x, [key]: v } : x)), key === 'contactNumber' ? 'tel' : key === 'officialEmail' ? 'email' : 'text'))}</div>)}</div>}
  </div>;
}
