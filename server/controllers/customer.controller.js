const User = require('../models/User');
const { isPhone, toAmount } = require('../utils/validate');
const { newInterest, round2 } = require('../utils/card');
const { dayRange } = require('../utils/dates');
const { debit, canPay, isLockedFD, reserveDailyLimit, releaseDailyLimit } = require('../utils/balance');
const Transaction = require('../models/Transaction');
const Message = require('../models/Message');
const DataConsent = require('../models/DataConsent');
const { sendTransactionEmail, sendTransactionSMS } = require('../utils/notifications');

const LARGE_TRANSFER_THRESHOLD = 10000;
const STARTING_CARD_LIMIT = 10000;

// GET /api/customer/accounts
exports.getAccounts = async (req, res) => {
  try {
    const user = await User.findById(req.user._id)
      .populate({
        path: 'assignedEmployeeId',
        select: 'firstName lastName email',
        populate: { path: 'assignedBranchId', select: 'name' }
      });
      
    // Dynamically calculate credit card eligibility and interest if active
    let creditCard = user.creditCard ? user.creditCard.toObject() : null;
    const totalBalance = user.accounts.reduce((sum, acc) => sum + acc.balance, 0);

    if (creditCard && creditCard.status === 'active') {
      const interest = newInterest(creditCard);
      if (interest) {
        // Only if the card did not change since we read it; otherwise the next visit adds it
        const { modifiedCount } = await User.updateOne(
          {
            _id: user._id,
            'creditCard.outstandingAmount': creditCard.outstandingAmount,
            'creditCard.interestUpdatedAt': creditCard.interestUpdatedAt ?? null,
          },
          { $set: { 'creditCard.interestAccrued': interest.interestAccrued, 'creditCard.interestUpdatedAt': interest.interestUpdatedAt } }
        );
        if (modifiedCount === 1) Object.assign(creditCard, interest);
      }
    } else if (!creditCard || creditCard.status === 'none') {
      if (totalBalance >= 50000) {
        user.creditCard = { status: 'eligible' };
        await user.save();
        creditCard = user.creditCard.toObject();
      }
    }

    res.json({
      success: true,
      accounts: user.accounts,
      poc: user.assignedEmployeeId,
      creditCard: creditCard
    });
  } catch (error) {
    console.error('Get accounts error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// GET /api/customer/transactions
exports.getTransactions = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const query = {
      $or: [
        { senderUserId: req.user._id },
        { receiverUserId: req.user._id },
      ],
    };

    if (startDate || endDate) {
      query.createdAt = dayRange(startDate, endDate);
    }

    let queryBuilder = Transaction.find(query).sort({ createdAt: -1 });
    if (!startDate && !endDate) {
      queryBuilder = queryBuilder.limit(50);
    }

    const transactions = await queryBuilder
      .populate('senderUserId', 'firstName lastName')
      .populate('receiverUserId', 'firstName lastName');

    res.json({ success: true, transactions });
  } catch (error) {
    console.error('Get transactions error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// GET /api/customer/profile
exports.getProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user._id)
      .select('-password')
      .populate('assignedBranchId', 'name location')
      .populate('assignedEmployeeId', 'firstName lastName email');

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    res.json({ success: true, profile: user });
  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// PATCH /api/customer/profile
exports.updateProfile = async (req, res) => {
  try {
    const { firstName, lastName, phone, address, dateOfBirth } = req.body;

    if (phone && !isPhone(phone)) {
      return res.status(400).json({ success: false, message: 'Phone number must be 10 digits.' });
    }

    const updateData = {};
    if (firstName) updateData.firstName = firstName;
    if (lastName) updateData.lastName = lastName;
    if (phone !== undefined) updateData.phone = phone;
    if (address !== undefined) updateData.address = address;
    if (dateOfBirth) updateData.dateOfBirth = new Date(dateOfBirth);

    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $set: updateData },
      { new: true, runValidators: true }
    ).select('-password');

    res.json({
      success: true,
      message: 'Profile updated successfully.',
      profile: user,
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/customer/transfer
exports.initiateTransfer = async (req, res) => {
  try {
    const { fromAccountNum, toAccountNum, amount, description } = req.body;

    // Validation
    if (!fromAccountNum || !toAccountNum || !amount) {
      return res.status(400).json({
        success: false,
        message: 'fromAccountNum, toAccountNum, and amount are required.',
      });
    }

    const transferAmount = toAmount(amount);
    if (!transferAmount) {
      return res.status(400).json({
        success: false,
        message: 'Amount must be a positive number.',
      });
    }

    if (fromAccountNum === toAccountNum) {
      return res.status(400).json({
        success: false,
        message: 'Cannot transfer to the same account.',
      });
    }

    // Verify sender account
    const sender = await User.findById(req.user._id);
    const senderAccount = sender.accounts.find(
      (acc) => acc.accountNumber === fromAccountNum
    );

    if (!senderAccount) {
      return res.status(404).json({
        success: false,
        message: 'Sender account not found.',
      });
    }

    if (senderAccount.isFrozen) {
      return res.status(403).json({
        success: false,
        message: 'Your account is frozen. Contact your branch manager.',
      });
    }

    if (isLockedFD(senderAccount)) {
      return res.status(403).json({
        success: false,
        message: 'This fixed deposit is locked until its maturity date.',
      });
    }

    if (senderAccount.balance < transferAmount) {
      return res.status(400).json({
        success: false,
        message: 'Insufficient funds.',
      });
    }

    // Verify receiver account
    const receiver = await User.findOne({
      'accounts.accountNumber': toAccountNum,
      role: 'customer',
    });

    if (!receiver) {
      return res.status(404).json({
        success: false,
        message: 'Recipient account not found.',
      });
    }

    const receiverAccount = receiver.accounts.find(
      (acc) => acc.accountNumber === toAccountNum
    );

    if (receiverAccount.isFrozen) {
      return res.status(403).json({
        success: false,
        message: 'Recipient account is frozen.',
      });
    }

    if (receiverAccount.accountType === 'FD') {
      return res.status(400).json({ success: false, message: 'Money cannot be sent to a fixed deposit account.' });
    }

    // One large transfer needs approval, and so do smaller ones to other people once they add up to more in a day
    const toSelf = receiver._id.equals(sender._id);
    const needsApproval = transferAmount > LARGE_TRANSFER_THRESHOLD
      || (!toSelf && !(await reserveDailyLimit(sender._id, transferAmount)));
    const status = needsApproval ? 'pending' : 'completed';

    if (!needsApproval && !(await debit(sender._id, fromAccountNum, transferAmount))) {
      if (!toSelf) await releaseDailyLimit(sender._id, transferAmount);
      return res.status(400).json({ success: false, message: 'Insufficient funds.' });
    }

    // Create transaction record
    const transaction = await Transaction.create({
      senderUserId: sender._id,
      senderAccountNum: fromAccountNum,
      receiverUserId: receiver._id,
      receiverAccountNum: toAccountNum,
      amount: transferAmount,
      type: 'transfer',
      status,
      description: description || '',
    });

    // If no approval needed, the sender was already debited above
    if (!needsApproval) {
      // Credit receiver
      await User.updateOne(
        { _id: receiver._id, 'accounts.accountNumber': toAccountNum },
        { $inc: { 'accounts.$.balance': transferAmount } }
      );
    }

    const populatedTx = await Transaction.findById(transaction._id)
      .populate('senderUserId', 'firstName lastName')
      .populate('receiverUserId', 'firstName lastName');

    // Send notifications (fire and forget)
    const senderName = `${sender.firstName} ${sender.lastName}`;
    const receiverName = `${receiver.firstName} ${receiver.lastName}`;

    // Notify sender (debit)
    sendTransactionEmail(sender.email, {
      subject: needsApproval ? 'Transfer waiting for approval' : undefined,
      type: 'debit',
      amount: transferAmount,
      description: description || 'Fund Transfer',
      counterpartyName: receiverName,
      status,
      accountNumber: fromAccountNum,
    }).catch(() => {});

    // Notify receiver (credit), once the money has really arrived
    if (!needsApproval) sendTransactionEmail(receiver.email, {
      type: 'credit',
      amount: transferAmount,
      description: description || 'Fund Transfer',
      counterpartyName: senderName,
      status,
      accountNumber: toAccountNum,
    }).catch(() => {});

    // SMS notifications
    if (sender.phone) {
      sendTransactionSMS(sender.phone, `VaultBank: ₹${transferAmount.toLocaleString('en-IN')} ${status === 'completed' ? 'debited from' : 'transfer pending for'} A/C ••${fromAccountNum.slice(-4)} to ${receiverName}. ${description || ''}`);
    }
    if (receiver.phone) {
      sendTransactionSMS(receiver.phone, `VaultBank: ₹${transferAmount.toLocaleString('en-IN')} ${status === 'completed' ? 'credited to' : 'incoming transfer pending for'} A/C ••${toAccountNum.slice(-4)} from ${senderName}.`);
    }

    res.status(201).json({
      success: true,
      message: needsApproval
        ? 'Transfer submitted for approval. Sending more than ₹10,000 in a day needs your branch manager.'
        : 'Transfer completed successfully.',
      transaction: populatedTx,
    });
  } catch (error) {
    console.error('Transfer error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/customer/fd/create
exports.createFD = async (req, res) => {
  try {
    const { sourceAccountNumber, amount, tenureMonths } = req.body;
    const fdAmount = toAmount(amount);
    const months = parseInt(tenureMonths);

    if (!fdAmount) {
      return res.status(400).json({ success: false, message: 'FD amount must be a positive number.' });
    }
    if (isNaN(months) || ![12, 36, 60].includes(months)) {
      return res.status(400).json({ success: false, message: 'Invalid tenure. Choose 12, 36, or 60 months.' });
    }

    const user = await User.findById(req.user._id);
    const sourceAccount = user.accounts.find(acc => acc.accountNumber === sourceAccountNumber);

    if (!sourceAccount) {
      return res.status(404).json({ success: false, message: 'Source account not found.' });
    }
    if (sourceAccount.accountType === 'FD') {
      return res.status(400).json({ success: false, message: 'Cannot open an FD using another FD account.' });
    }
    if (sourceAccount.isFrozen) {
      return res.status(403).json({ success: false, message: 'Source account is frozen.' });
    }
    if (sourceAccount.balance < fdAmount) {
      return res.status(400).json({ success: false, message: 'Insufficient funds in the selected source account.' });
    }

    // Calculate interest details (7.1% p.a. compounded annually)
    const rate = 0.071;
    const years = months / 12;
    const maturityAmount = Math.round(fdAmount * Math.pow(1 + rate, years) * 100) / 100;
    const maturityDate = new Date();
    maturityDate.setMonth(maturityDate.getMonth() + months);

    // Debit source account
    if (!(await debit(user._id, sourceAccountNumber, fdAmount))) {
      return res.status(400).json({ success: false, message: 'Insufficient funds in the selected source account.' });
    }

    // Create unique 12-digit account number for FD starting with 9090
    let fdAccountNumber = '9090';
    for (let i = 0; i < 8; i++) {
      fdAccountNumber += Math.floor(Math.random() * 10).toString();
    }

    // Create the FD subdocument
    const newFD = {
      accountType: 'FD',
      accountNumber: fdAccountNumber,
      balance: fdAmount,
      isFrozen: false,
      interestRate: rate * 100, // e.g. 7.1
      maturityDate,
      maturityAmount
    };

    // Push FD to user accounts
    await User.updateOne(
      { _id: user._id },
      { $push: { accounts: newFD } }
    );

    // Create transaction log
    const transaction = await Transaction.create({
      senderUserId: user._id,
      senderAccountNum: sourceAccountNumber,
      receiverUserId: user._id,
      receiverAccountNum: fdAccountNumber,
      amount: fdAmount,
      type: 'transfer',
      status: 'completed',
      description: `Opened ${months}-month Fixed Deposit @ 7.1% p.a.`
    });

    // Send FD creation notification
    sendTransactionEmail(user.email, {
      type: 'debit',
      amount: fdAmount,
      description: `Fixed Deposit opened (${months} months @ 7.1% p.a.)`,
      counterpartyName: 'VaultBank FD',
      status: 'completed',
      accountNumber: sourceAccountNumber,
    }).catch(() => {});

    if (user.phone) {
      sendTransactionSMS(user.phone, `VaultBank: FD of ₹${fdAmount.toLocaleString('en-IN')} created for ${months} months @ 7.1% p.a. Maturity: ₹${maturityAmount.toLocaleString('en-IN')}`);
    }

    res.status(201).json({
      success: true,
      message: 'Fixed Deposit created successfully!',
      transaction,
      fdAccount: newFD
    });

  } catch (error) {
    console.error('Create FD error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// GET /api/customer/managers
exports.getManagers = async (req, res) => {
  try {
    const managers = await User.find({ role: 'employee', isActive: true })
      .select('firstName lastName email')
      .populate('assignedBranchId', 'name location');
    res.json({ success: true, managers });
  } catch (error) {
    console.error('Get managers error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// PATCH /api/customer/assign-manager
exports.assignManager = async (req, res) => {
  try {
    const { employeeId } = req.body;
    if (!employeeId) {
      return res.status(400).json({ success: false, message: 'Employee ID is required.' });
    }

    const employee = await User.findOne({ _id: employeeId, role: 'employee', isActive: true });
    if (!employee) {
      return res.status(404).json({ success: false, message: 'Branch manager not found or inactive.' });
    }

    await User.findByIdAndUpdate(req.user._id, {
      $set: {
        assignedEmployeeId: employee._id,
        assignedBranchId: employee.assignedBranchId
      }
    });

    res.json({
      success: true,
      message: `Branch manager ${employee.firstName} ${employee.lastName} successfully assigned.`,
    });
  } catch (error) {
    console.error('Assign manager error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/customer/deposit
exports.requestDeposit = async (req, res) => {
  try {
    const { accountNum, amount, depositDate, depositLocation, sourceOfFunds } = req.body;
    
    if (!accountNum || !amount || !depositDate || !depositLocation || !sourceOfFunds) {
      return res.status(400).json({ success: false, message: 'All deposit details are required.' });
    }

    const depositAmount = toAmount(amount);
    if (!depositAmount) {
      return res.status(400).json({ success: false, message: 'Deposit amount must be a positive number.' });
    }

    const user = await User.findById(req.user._id);
    const selectedAccount = user.accounts.find(a => a.accountNumber === accountNum);
    if (!selectedAccount) {
      return res.status(404).json({ success: false, message: 'Selected account not found.' });
    }
    if (selectedAccount.accountType === 'FD') {
      return res.status(400).json({ success: false, message: 'Money cannot be added to a fixed deposit account.' });
    }
    if (selectedAccount.isFrozen) {
      return res.status(400).json({ success: false, message: 'Selected account is frozen.' });
    }

    const formattedDesc = `Deposit Request: [Source: ${sourceOfFunds}] [Location: ${depositLocation}] [Date: ${new Date(depositDate).toLocaleDateString('en-IN')}]`;

    const transaction = await Transaction.create({
      receiverUserId: user._id,
      receiverAccountNum: accountNum,
      amount: depositAmount,
      type: 'deposit',
      status: 'pending',
      description: formattedDesc
    });

    res.status(201).json({
      success: true,
      message: 'Deposit request submitted successfully to your branch manager for approval.',
      transaction
    });
  } catch (error) {
    console.error('Request deposit error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/customer/credit-card/apply
exports.applyForCreditCard = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    const totalBalance = user.accounts.reduce((sum, acc) => sum + acc.balance, 0);
    
    if (totalBalance < 50000 && (!user.creditCard || user.creditCard.status !== 'eligible')) {
      return res.status(400).json({ success: false, message: 'You are not eligible for a credit card. Requires minimum ₹50,000 total balance.' });
    }

    if (user.creditCard && ['applied', 'active', 'frozen'].includes(user.creditCard.status)) {
      return res.status(400).json({ success: false, message: 'You already have a card or a pending application. If your card is frozen, contact your branch manager.' });
    }

    user.creditCard = {
      ...user.creditCard,
      status: 'applied',
      applicationDate: new Date(),
    };
    await user.save();

    res.json({ success: true, message: 'Credit card application submitted successfully.', creditCard: user.creditCard });
  } catch (error) {
    console.error('Credit card application error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/customer/credit-card/spend
exports.spendCreditCard = async (req, res) => {
  try {
    const { amount, merchant } = req.body;
    if (!amount || !merchant) {
      return res.status(400).json({ success: false, message: 'Amount and merchant name are required.' });
    }

    const spendAmount = toAmount(amount);
    if (!spendAmount) {
      return res.status(400).json({ success: false, message: 'Amount must be a positive number.' });
    }

    const user = await User.findById(req.user._id);
    if (!user.creditCard || !['active'].includes(user.creditCard.status)) {
      if (user.creditCard && user.creditCard.status === 'frozen') {
        return res.status(403).json({ success: false, message: 'Your credit card is frozen. Contact your branch manager to unfreeze it.' });
      }
      return res.status(400).json({ success: false, message: 'You do not have an active credit card.' });
    }

    if (spendAmount > user.creditCard.availableLimit) {
      return res.status(400).json({ success: false, message: 'Transaction declined: Limit exceeded.' });
    }

    // Set due date on first spend of a new billing cycle (45-day grace)
    const billing = {};
    if (!user.creditCard.dueDate || user.creditCard.outstandingAmount === 0) {
      const newDue = new Date();
      newDue.setDate(newDue.getDate() + 45);
      billing['creditCard.dueDate'] = newDue;
      billing['creditCard.lastBillingDate'] = new Date();
    }

    // Check the limit and use it in one step, so two purchases at once cannot pass it
    const charged = await User.findOneAndUpdate(
      { _id: user._id, 'creditCard.status': 'active', 'creditCard.availableLimit': { $gte: spendAmount } },
      { $inc: { 'creditCard.outstandingAmount': spendAmount, 'creditCard.availableLimit': -spendAmount }, $set: billing },
      { new: true }
    );
    if (!charged) {
      return res.status(400).json({ success: false, message: 'Transaction declined: Limit exceeded.' });
    }

    // Log card spend transaction
    await Transaction.create({
      senderUserId: user._id,
      senderAccountNum: 'CC-' + user.creditCard.cardNumber.slice(-4),
      amount: spendAmount,
      type: 'withdrawal',
      status: 'completed',
      description: `Credit Card Spend: ${merchant}`
    });

    res.json({
      success: true,
      message: `Transaction of ₹${spendAmount.toLocaleString('en-IN')} approved at ${merchant}.`,
      creditCard: charged.creditCard
    });
  } catch (error) {
    console.error('Spend credit card error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/customer/credit-card/pay
exports.repayCreditCard = async (req, res) => {
  try {
    const { amount, sourceAccountNum } = req.body;
    if (!amount || !sourceAccountNum) {
      return res.status(400).json({ success: false, message: 'Amount and source account are required.' });
    }

    const payAmount = toAmount(amount);
    if (!payAmount) {
      return res.status(400).json({ success: false, message: 'Repayment amount must be a positive number.' });
    }

    const user = await User.findById(req.user._id);
    if (!user.creditCard || !['active'].includes(user.creditCard.status)) {
      if (user.creditCard && user.creditCard.status === 'frozen') {
        return res.status(403).json({ success: false, message: 'Your credit card is frozen. Contact your branch manager to unfreeze it.' });
      }
      return res.status(400).json({ success: false, message: 'You do not have an active credit card.' });
    }

    const outstandingDues = round2(user.creditCard.outstandingAmount + (user.creditCard.interestAccrued || 0));

    if (payAmount > outstandingDues) {
      return res.status(400).json({ success: false, message: `Repayment amount exceeds outstanding dues (Max: ₹${outstandingDues}).` });
    }

    const account = user.accounts.find(a => a.accountNumber === sourceAccountNum);
    if (!account) {
      return res.status(404).json({ success: false, message: 'Source account not found.' });
    }
    if (account.isFrozen) {
      return res.status(403).json({ success: false, message: 'Source account is frozen.' });
    }
    if (isLockedFD(account)) {
      return res.status(403).json({ success: false, message: 'This fixed deposit is locked until its maturity date.' });
    }
    if (account.balance < payAmount) {
      return res.status(400).json({ success: false, message: 'Insufficient funds in selected account.' });
    }

    const outstandingBefore = user.creditCard.outstandingAmount;
    const interestBefore = user.creditCard.interestAccrued;
    const now = new Date();
    const isLate = now > new Date(user.creditCard.dueDate);
    let cibilChange = isLate ? -35 : 15;
    const newCibil = Math.min(900, Math.max(300, (user.creditCard.cibilScore || 750) + cibilChange));

    // Update CC outstanding
    if (payAmount >= user.creditCard.interestAccrued) {
      const remainingPay = payAmount - user.creditCard.interestAccrued;
      user.creditCard.interestAccrued = 0;
      user.creditCard.outstandingAmount = round2(user.creditCard.outstandingAmount - remainingPay);
      user.creditCard.availableLimit = Math.min(user.creditCard.cardLimit, round2(user.creditCard.availableLimit + remainingPay));
    } else {
      user.creditCard.interestAccrued = round2(user.creditCard.interestAccrued - payAmount);
    }

    user.creditCard.cibilScore = newCibil;

    if (user.creditCard.outstandingAmount === 0 && user.creditCard.interestAccrued === 0) {
      const nextDue = new Date();
      nextDue.setDate(nextDue.getDate() + 45);
      user.creditCard.dueDate = nextDue;
    }

    // Take the money and update the card in one step, only if neither changed since we read them
    const paid = await User.findOneAndUpdate(
      {
        _id: user._id,
        'creditCard.status': 'active',
        'creditCard.outstandingAmount': outstandingBefore,
        'creditCard.interestAccrued': interestBefore || { $in: [0, null] },
        accounts: canPay(sourceAccountNum, payAmount),
      },
      { $inc: { 'accounts.$.balance': -payAmount }, $set: { creditCard: user.creditCard.toObject() } },
      { new: true }
    );
    if (!paid) {
      return res.status(409).json({ success: false, message: 'Your account or card just changed. Please try again.' });
    }

    // Log repayment transaction
    await Transaction.create({
      senderUserId: user._id,
      senderAccountNum: sourceAccountNum,
      amount: payAmount,
      type: 'transfer',
      status: 'completed',
      description: `Credit Card Repayment (${isLate ? 'Late' : 'On-time'})`
    });

    res.json({
      success: true,
      message: `Repayment of ₹${payAmount.toLocaleString('en-IN')} successful. CIBIL score is now ${newCibil}.`,
      creditCard: paid.creditCard,
      accounts: paid.accounts
    });
  } catch (error) {
    console.error('Repay credit card error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/customer/messages
exports.sendMessage = async (req, res) => {
  try {
    const { messageText } = req.body;
    if (!messageText || !messageText.trim()) {
      return res.status(400).json({ success: false, message: 'Message text is required.' });
    }
    const customer = await User.findById(req.user._id);
    if (!customer.assignedEmployeeId) {
      return res.status(400).json({ success: false, message: 'No branch manager assigned to your account.' });
    }

    const newMessage = await Message.create({
      senderUserId: customer._id,
      receiverUserId: customer.assignedEmployeeId,
      messageText,
    });

    res.status(201).json({ success: true, message: 'Message sent successfully to your branch manager.', data: newMessage });
  } catch (error) {
    console.error('Send message error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// GET /api/customer/messages
exports.getMessages = async (req, res) => {
  try {
    const messages = await Message.find({
      $or: [
        { senderUserId: req.user._id },
        { receiverUserId: req.user._id }
      ]
    })
      .sort({ createdAt: 1 })
      .populate('senderUserId', 'firstName lastName email')
      .populate('receiverUserId', 'firstName lastName email');
    res.json({ success: true, messages });
  } catch (error) {
    console.error('Get messages error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// Matched at the start of a word, so 'Current' does not count as rent
const CATEGORIES = [
  ['Food', /\b(food|restaurant|swiggy|zomato|eats)/i],
  ['Utilities', /\b(utility|bill|power|electricity|water|recharge)/i],
  ['Subscriptions', /\b(subscription|netflix|spotify|prime|youtube)/i],
  ['Rent', /\b(rent|house|flat|pg)\b/i],
  ['Entertainment', /\b(movie|pvr|bookmyshow|entertainment|game|play)/i],
  ['Investments', /\b(sip|mutual fund|stock|invest|groww|zerodha|fixed deposit|fd)/i],
];
const categorize = (tx) => CATEGORIES.find(([, words]) => words.test(tx.description || ''))?.[0] || 'Transfers';

// GET /api/customer/transactions/summary
exports.getTransactionSummary = async (req, res) => {
  try {
    const { month } = req.query; // format 'YYYY-MM'
    const targetDate = month ? new Date(month + '-01') : new Date();

    const startDate = new Date(targetDate.getFullYear(), targetDate.getMonth() - 2, 1);
    const endDate = new Date(targetDate.getFullYear(), targetDate.getMonth() + 1, 1);

    const txs = await Transaction.find({
      senderUserId: req.user._id, // spending only, not money received
      status: 'completed',
      createdAt: { $gte: startDate, $lt: endDate }
    }).sort({ createdAt: 1 });

    const monthlySummary = {};

    txs.forEach(tx => {
      const date = new Date(tx.createdAt);
      const yearMonth = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      
      if (!monthlySummary[yearMonth]) {
        monthlySummary[yearMonth] = {
          Food: 0,
          Utilities: 0,
          Subscriptions: 0,
          Rent: 0,
          Entertainment: 0,
          Investments: 0,
          Transfers: 0
        };
      }

      const cat = categorize(tx);
      monthlySummary[yearMonth][cat] += tx.amount;
    });

    res.json({
      success: true,
      monthlySummary,
      categories: ['Food', 'Utilities', 'Subscriptions', 'Rent', 'Entertainment', 'Investments', 'Transfers']
    });
  } catch (error) {
    console.error('Get transaction summary error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// GET /api/customer/consents
exports.getConsents = async (req, res) => {
  try {
    const consents = await DataConsent.find({ customerId: req.user._id })
      .populate('requestedBy', 'firstName lastName email role')
      .sort({ createdAt: -1 });
    res.json({ success: true, consents });
  } catch (error) {
    console.error('Get consents error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/customer/consents/:id/respond
exports.respondToConsent = async (req, res) => {
  try {
    const { action } = req.body; // 'grant' or 'deny'
    if (!['grant', 'deny'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Invalid action. Must be grant or deny.' });
    }

    const consent = await DataConsent.findOne({ _id: req.params.id, customerId: req.user._id });
    if (!consent) {
      return res.status(404).json({ success: false, message: 'Consent request not found.' });
    }

    if (consent.status !== 'pending') {
      return res.status(400).json({ success: false, message: `Consent has already been resolved as ${consent.status}.` });
    }

    if (action === 'grant') {
      consent.status = 'granted';
      consent.grantedAt = new Date();
      consent.expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 days
    } else {
      consent.status = 'denied';
    }

    await consent.save();
    res.json({ success: true, message: `Consent ${consent.status}.`, consent });
  } catch (error) {
    console.error('Respond to consent error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/customer/consents/:id/revoke
exports.revokeConsent = async (req, res) => {
  try {
    const consent = await DataConsent.findOne({ _id: req.params.id, customerId: req.user._id });
    if (!consent) {
      return res.status(404).json({ success: false, message: 'Consent record not found.' });
    }

    if (consent.status !== 'granted') {
      return res.status(400).json({ success: false, message: `Cannot revoke consent with status: ${consent.status}` });
    }

    consent.status = 'revoked';
    consent.revokedAt = new Date();
    await consent.save();

    res.json({ success: true, message: 'Consent revoked successfully.', consent });
  } catch (error) {
    console.error('Revoke consent error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/customer/credit-card/limit-increase
exports.requestLimitIncreaseConsent = async (req, res) => {
  try {
    const { action } = req.body; // 'grant' or 'deny'
    const user = await User.findById(req.user._id);

    if (!user.creditCard || user.creditCard.status !== 'active') {
      return res.status(400).json({ success: false, message: 'You do not have an active credit card.' });
    }

    // One self-service increase per card. Checked and applied in one step, so repeated clicks cannot stack it.
    let upgraded;
    if (action === 'grant') {
      upgraded = await User.findOneAndUpdate(
        { _id: user._id, 'creditCard.status': 'active', 'creditCard.cardLimit': { $lte: STARTING_CARD_LIMIT } },
        { $inc: { 'creditCard.cardLimit': 15000, 'creditCard.availableLimit': 15000 } },
        { new: true }
      );
      if (!upgraded) {
        return res.status(400).json({ success: false, message: 'Your card limit has already been increased once. Please contact your branch manager.' });
      }
    }

    // Identify relationship manager or default employee
    const managerId = user.assignedEmployeeId || req.user._id; 

    // Log the consent decision
    const consent = await DataConsent.create({
      customerId: req.user._id,
      requestedBy: managerId,
      purpose: 'credit_assessment (Credit Card Limit Increase Request)',
      dataScope: ['transactions_6m', 'account_summary'],
      status: action === 'grant' ? 'granted' : 'denied',
      grantedAt: action === 'grant' ? new Date() : null,
      expiresAt: action === 'grant' ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) : null
    });

    if (upgraded) {
      return res.json({ 
        success: true, 
        message: 'Consent granted. Your credit card limit has been upgraded by ₹15,000!', 
        creditCard: upgraded.creditCard,
        consent 
      });
    }

    res.json({ 
      success: true, 
      message: 'Limit increase request cancelled as data sharing consent was denied.', 
      consent 
    });
  } catch (error) {
    console.error('Request limit increase consent error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};
