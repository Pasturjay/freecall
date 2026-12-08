// Starter guides for support agents, by kind of organisation. Agents edit the steps before sending them to the caller.
// Every step is one clear action, written for someone who may be new to smartphones.
const PIN = 'Never ask for, or accept, a PIN, password, one-time code (OTP), CVV or full card number. Tell the caller to use only the official app or website.';
const g = (id, label, steps) => ({ id, label, steps });

export const VERTICALS = {
  fintech: { label: 'Fintech and banking', caution: PIN, categories: [
    g('failed-transfer', 'Failed or pending transfer', ['Open the official app and sign in.', 'Tap History or Transactions.', 'Find the transfer and tap it to see the status.', 'Take note of the date, amount and reference number.', 'If it says Pending, wait 30 minutes, then check again.', 'If it still shows Failed or Pending, tell us the reference number so we can raise it.']),
    g('login', 'Cannot sign in to the app', ['Check you are using the official app, not a link from a message.', 'Make sure your phone has data or Wi-Fi.', 'Update the app from the Play Store or App Store.', 'Tap Forgot password and follow the steps on the screen.', 'Close the app fully and open it again.']),
    g('card', 'Card declined or blocked', ['Open the official app and go to Cards.', 'Check the card is switched On for online and international use.', 'Check your balance is enough for the amount.', 'Wait a few minutes and try the payment once more.', 'If it still fails, we will check the card status with you.']),
    g('verification', 'Account verification (KYC)', ['Open the app and go to Profile, then Verification.', 'Make sure the photo is clear, bright and shows the whole document.', 'Check your name matches your ID exactly.', 'Submit and wait for the confirmation message.', 'Do not read your full ID number aloud on this call. Type it in the app only.']),
    g('dispute', 'Report an unauthorised transaction', ['Open the app and find the transaction.', 'Tap Report a problem or Dispute.', 'Choose "I did not make this payment".', 'Block the card from the Cards screen to stop further use.', 'Note the reference number. We will log the case now.']),
  ] },
  ecommerce: { label: 'E-commerce and retail', caution: 'Never ask for a card number, CVV, PIN or OTP. Payments are made only on the official checkout page.', categories: [
    g('track', 'Where is my order?', ['Open the website or app and sign in.', 'Go to My Orders.', 'Tap the order to see its tracking status.', 'Check that the delivery address and phone number are right.', 'If it has not moved in 2 days, tell us the order number.']),
    g('payment', 'Payment taken but no order', ['Check your email and SMS for an order confirmation.', 'Open My Orders and look for the order.', 'Check your bank app to see if the money was debited once or twice.', 'Do not pay again yet.', 'Give us the payment reference so we can match it.']),
    g('return', 'Return or refund', ['Open My Orders and tap the item.', 'Tap Return or Refund.', 'Choose the reason and add a clear photo if asked.', 'Pack the item in its original packaging.', 'Keep the return number until the refund arrives.']),
    g('account', 'Account or password problem', ['Tap Forgot password on the sign-in page.', 'Enter the email or phone number you registered with.', 'Open the link we send you. Do not share it with anyone.', 'Choose a new password you do not use elsewhere.']),
    g('address', 'Change delivery address', ['Open My Orders and tap the order.', 'Tap Change address if it is shown.', 'Enter the full street, area and a phone number.', 'If the button is missing, the order has shipped. Tell us and we will contact the rider.']),
  ] },
  ngo: { label: 'NGO and non-profit', caution: 'Keep personal and sensitive information to a minimum. Never ask for ID numbers, bank details or passwords on this call.', categories: [
    g('register', 'Register for a programme', ['Open the registration link we send you.', 'Fill in your name and phone number.', 'Choose the programme or location from the list.', 'Check your details, then tap Submit.', 'You will get a confirmation message. Keep it.']),
    g('form', 'Help filling a form', ['Open the form link.', 'Go one question at a time and read it aloud with us.', 'Skip anything marked optional if you are unsure.', 'Tap Submit when the last question is done.', 'Take a screenshot of the confirmation page.']),
    g('enquiry', 'Programme or eligibility enquiry', ['Tell us your location and the programme name.', 'We will check the current requirements with you.', 'Note the next date or deadline we give you.', 'We will send the details by message.']),
    g('report', 'Report a problem or concern', ['Tell us what happened, when and where.', 'You may stay anonymous if you prefer.', 'We will write it down and read it back to you.', 'Note your case number to follow up later.']),
  ] },
  school: { label: 'School and education', caution: 'Never ask for portal passwords. Students must reset their own passwords.', categories: [
    g('portal', 'Cannot sign in to the portal', ['Open the school portal from the official website.', 'Type your student number or email carefully.', 'Tap Forgot password and follow the steps.', 'Check your spam folder if the reset email does not arrive.', 'Try again after 10 minutes.']),
    g('fees', 'Fee payment problem', ['Open the Payments page on the portal.', 'Choose the term and fee type.', 'Pay only on the official payment page.', 'Save the receipt or reference number.', 'If your account was debited but not updated, give us the reference.']),
    g('results', 'View results or transcripts', ['Sign in to the portal.', 'Open Results or Academics.', 'Choose the session and term.', 'If results are missing, check that all fees are cleared.', 'Tell us your class and student number.']),
    g('admission', 'Admission or registration help', ['Open the admission page on the school website.', 'Create an account with an email you can access.', 'Upload clear photos of the documents asked for.', 'Review everything, then submit.', 'Keep the application number.']),
  ] },
  clinic: { label: 'Clinic and health', caution: 'Do not give medical diagnosis or treatment advice. For an emergency, tell the caller to go to the nearest hospital or call the local emergency number now.', categories: [
    g('appointment', 'Book or change an appointment', ['Open the booking link or the clinic app.', 'Choose the service and a date.', 'Pick a time that suits you.', 'Confirm with your name and phone number.', 'You will get a reminder message before the visit.']),
    g('portal', 'Patient portal sign-in', ['Open the official patient portal.', 'Use the phone number or email you gave the clinic.', 'Tap Forgot password if needed.', 'Do not share the code we send you with anyone.']),
    g('results', 'Collect or view test results', ['Sign in to the patient portal.', 'Open Results.', 'If results are not ready, we will tell you the expected date.', 'Results are explained only by your doctor.']),
    g('refill', 'Prescription refill request', ['Tell us the name of the medicine on your last prescription.', 'We will send the request to your doctor.', 'We will message you when it is approved.', 'Collect it from the pharmacy with your ID.']),
  ] },
  government: { label: 'Government and public service', caution: 'Never ask for passwords, PINs or full ID numbers on this call. Direct callers to the official .gov.ng website only.', categories: [
    g('portal', 'Online portal or form help', ['Open the official government website. Check the address ends with .gov.ng.', 'Create an account or sign in.', 'Choose the service you need.', 'Fill every required field, then submit.', 'Save the reference number.']),
    g('payment', 'Payment or receipt problem', ['Open the payment page on the official site.', 'Check the amount and the service name.', 'Use the official payment option only.', 'Save the receipt. Give us the reference if there was a problem.']),
    g('status', 'Check an application status', ['Open the Track or Status page.', 'Enter your reference number.', 'Note the status shown.', 'If it has not changed for the stated time, tell us the reference.']),
  ] },
  general: { label: 'General business', caution: 'Never ask for a PIN, password, OTP or full card number.', categories: [
    g('howto', 'How do I use a feature?', ['Open the website or app.', 'Tell us which screen you can see.', 'Tap the option we describe.', 'Tell us what happens after you tap it.']),
    g('account', 'Account or sign-in problem', ['Check you are on the official website or app.', 'Tap Forgot password.', 'Follow the link sent to your email or phone.', 'Choose a new password and sign in again.']),
    g('order', 'Order or payment question', ['Find your receipt or confirmation message.', 'Tell us the order or reference number.', 'We will check it and tell you the next step.']),
    g('other', 'Something else', ['Tell us what you were trying to do.', 'Tell us what you expected to happen.', 'Tell us what happened instead.']),
  ] },
};
VERTICALS.sme = VERTICALS.general; VERTICALS.faith = VERTICALS.general; VERTICALS.other = VERTICALS.general;
export const verticalFor = (t) => VERTICALS[t] || VERTICALS.general;
export const OUTCOMES = [['resolved', 'Resolved'], ['follow_up', 'Needs follow-up'], ['escalated', 'Escalated'], ['unresolved', 'Not resolved']];
