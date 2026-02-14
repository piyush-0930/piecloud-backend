const mongoose = require("mongoose");

const ticketSchema = new mongoose.Schema(
  {
    ticketId: { type: String, unique: true },
    email: String,
    category: String,
    message: String,
    status: {
      type: String,
      default: "Pending",
    },
    remarks: {
      type: String,
      default: "Your complaint has been received.",
    },
    feedbackStars: Number,
  },
  { timestamps: true }
);

module.exports = mongoose.model("Ticket", ticketSchema);
