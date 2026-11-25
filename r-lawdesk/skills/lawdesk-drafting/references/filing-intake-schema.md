# Unified Filing Intake JSON

Use this structure as the single intake record for either litigation or enforcement. Retain unavailable values as `[to be filled]` or `[to be verified]`; do not remove fields by guessing their contents.

```json
{
  "matter_type": "litigation",
  "common": {
    "court": {
      "name": "[to be verified]",
      "basis_or_requirement": "[to be verified]",
      "official_element_form_available": false
    },
    "parties": {
      "applicant_or_plaintiff": {
        "type": "legal_person",
        "name": "",
        "unified_credit_code_or_id": "",
        "address": "",
        "legal_representative": "",
        "legal_representative_title": "",
        "contact": ""
      },
      "respondent_or_defendant": {
        "type": "legal_person",
        "name": "",
        "unified_credit_code_or_id": "",
        "address": "",
        "legal_representative": "",
        "legal_representative_title": "",
        "contact": ""
      }
    },
    "lawyers": [
      {
        "name": "",
        "firm": "",
        "phone": "",
        "general_authority": true,
        "special_authorities": []
      }
    ],
    "service": {
      "address": "",
      "electronic_service": "",
      "contact": ""
    },
    "evidence_gaps": [],
    "date": ""
  },
  "litigation": {
    "cause_of_action": "",
    "contract_or_transaction": {
      "number": "",
      "date": "",
      "subject_matter": "",
      "key_terms": ""
    },
    "claims": [],
    "facts_and_reasons": "",
    "evidence_groups": []
  },
  "enforcement": {
    "effective_instrument": {
      "type": "",
      "issuing_authority": "",
      "case_number": "",
      "date": "",
      "effective_date": "[to be verified]",
      "operative_part": "",
      "service_or_effectiveness_proof": ""
    },
    "application_items": [
      {
        "sequence": 1,
        "item": "",
        "principal": "",
        "interest_basis": "",
        "interest_start_date": "",
        "interest_end_date": "payment in full",
        "calculated_to_date": "",
        "temporary_amount": "[to be calculated]"
      }
    ],
    "performance_status": "",
    "preservation": {
      "exists": false,
      "court_or_case_number": "",
      "property_or_measure": "",
      "status": ""
    },
    "property_clues": [
      {
        "type": "",
        "description": "",
        "source": "",
        "verification_status": "[to be verified]"
      }
    ],
    "execution_costs": "",
    "element_application": {
      "requested": false,
      "court_form_name_or_link": "[to be verified]",
      "execution_basis_summary": "",
      "monetary_items_summary": "",
      "preservation_summary": "",
      "property_clues_summary": ""
    }
  }
}
```

Set `matter_type` to `litigation` or `enforcement`. Complete only the matching branch, while retaining `common`. For enforcement, copy the operative part of the effective legal instrument faithfully before preparing `application_items`; do not recast it as a new claim.
