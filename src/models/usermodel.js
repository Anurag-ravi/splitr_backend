const mongoose = require('mongoose');

const generateRandomNumber = () => {
    // Generate a random number between 1 and 24
    return (Math.floor(Math.random() * 24) + 1).toString();
}
const userSchema = new mongoose.Schema({
    name: {type: String},
    country_code: {type: String,},
    email: {type: String, required: true,unique: true},
    phone: {type: String},
    verified: {type: Boolean, default: false},
    created: {type: Date, default: Date.now},
    dp: { type: String, default: generateRandomNumber },
    fcm_tokens: [{ type: String }],
    // Bumped to invalidate every token issued so far (see POST /auth/logout-all)
    token_version: { type: Number, default: 0 },
});

userSchema.index({ phone: 1 });
userSchema.index({ fcm_tokens: 1 });
// Accounts created before emails were normalised may have mixed case.
userSchema.index(
    { email: 1 },
    { name: 'email_ci', collation: { locale: 'en', strength: 2 } }
);


const User = mongoose.model('User', userSchema);
module.exports = User;
