import type { Contact } from "@/types";
import { contactDisplayName } from "@/lib/contacts/display-name";

export const CONTACT_VARIABLE_FIELDS = ["name", "phone", "email", "company"] as const;

export type ContactVariableField = (typeof CONTACT_VARIABLE_FIELDS)[number];

export function isContactVariableField(value: string): value is ContactVariableField {
  return (CONTACT_VARIABLE_FIELDS as readonly string[]).includes(value);
}

export function contactVariableValue(
  contact: Pick<Contact, ContactVariableField> &
    Partial<Pick<Contact, "wa_profile_name" | "wa_username" | "wa_user_id">>,
  field: string,
): string | undefined {
  if (!isContactVariableField(field)) return undefined;
  if (field === "name") {
    // Fall back through wa_profile_name → phone/handle: `name` is null for
    // any contact an operator hasn't named, and substituting an empty
    // string would send "Hi ," to them.
    return contactDisplayName(contact) || undefined;
  }
  return contact[field] ?? undefined;
}
